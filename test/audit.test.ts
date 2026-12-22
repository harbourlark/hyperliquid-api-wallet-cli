import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import {
  auditAccounts,
  auditExitCode,
  auditToCsv,
  classifyAuditAgent,
  computeRateLimitUtilisation,
  parseAddressList,
  resolveExportFormat,
  serialiseAudit,
  worstAgentStatus,
  writeAuditExport,
  type AuditReadClient,
} from '../src/audit.js';

const A1 = '0x2449922cb820e0cf5b51daf84341019157431c74';
const A2 = '0x98769d0df2e6889951fcb9ebbc13c213c4e72507';
const A3 = '0x76deb8e3504efec99c49b7ee7b8e5de5cffb70a3';
const AGENT = '0xb58cfa111111111111111111111111111145eb96';
const DAY = 86_400_000;
const NOW = 1_766_000_000_000;

interface FakeAccount {
  role?: unknown;
  agents?: Array<{ address: string; name: string; validUntil: number | null }>;
  rate?: { cumVlm: string; nRequestsUsed: number; nRequestsCap: number; nRequestsSurplus: number };
  equity?: string;
  fail?: boolean;
}

function fakeClient(accounts: Record<string, FakeAccount>, calls: string[] = []): AuditReadClient {
  const get = (user: string): FakeAccount => accounts[user.toLowerCase()] ?? {};
  return {
    async getUserRole({ user }) {
      calls.push(`role:${user}`);
      if (get(user).fail) throw new Error('upstream unavailable');
      return get(user).role ?? { role: 'user' };
    },
    async getExtraAgents({ user }) {
      calls.push(`agents:${user}`);
      return get(user).agents ?? [];
    },
    async getUserRateLimit({ user }) {
      calls.push(`rate:${user}`);
      return get(user).rate ?? { cumVlm: '0', nRequestsUsed: 0, nRequestsCap: 10_000, nRequestsSurplus: 0 };
    },
    async getPerpAccountSummary({ user }) {
      return { marginSummary: { accountValue: get(user).equity ?? '0' } };
    },
  };
}

describe('audit expiry classification', () => {
  it('classifies OK, EXPIRING_SOON, EXPIRED, and NONE', () => {
    assert.equal(classifyAuditAgent(NOW + 60 * DAY, NOW), 'OK');
    assert.equal(classifyAuditAgent(NOW + 14 * DAY, NOW), 'EXPIRING_SOON');
    assert.equal(classifyAuditAgent(NOW + 15 * DAY, NOW), 'OK');
    assert.equal(classifyAuditAgent(NOW - 1, NOW), 'EXPIRED');
    assert.equal(classifyAuditAgent(NOW, NOW), 'EXPIRED');
    assert.equal(classifyAuditAgent(null, NOW), 'NONE');
  });

  it('respects a configurable warn window', () => {
    assert.equal(classifyAuditAgent(NOW + 20 * DAY, NOW, 30), 'EXPIRING_SOON');
    assert.equal(classifyAuditAgent(NOW + 5 * DAY, NOW, 3), 'OK');
  });

  it('picks the worst status across agents', () => {
    assert.equal(worstAgentStatus(['OK', 'NONE', 'EXPIRING_SOON']), 'EXPIRING_SOON');
    assert.equal(worstAgentStatus(['EXPIRING_SOON', 'EXPIRED']), 'EXPIRED');
    assert.equal(worstAgentStatus(['NONE', 'NONE']), 'NONE');
    assert.equal(worstAgentStatus([]), 'NONE');
  });
});

describe('audit rate-limit utilisation', () => {
  it('computes allowance, remaining quota, and warning status', () => {
    const r = computeRateLimitUtilisation(
      { cumVlm: '50000.5', nRequestsUsed: 9_000, nRequestsCap: 10_000, nRequestsSurplus: 0 },
      80,
    );
    assert.equal(r.totalAllowance, 10_000);
    assert.equal(r.requestsRemaining, 1_000);
    assert.equal(r.utilisationPercent, 90);
    assert.equal(r.remainingQuotaPercent, 10);
    assert.equal(r.status, 'NEAR_CAP');
    assert.equal(r.cumulativeVolumeUsd, 50000.5);
  });

  it('includes surplus in the allowance and stays OK below the threshold', () => {
    const r = computeRateLimitUtilisation(
      { cumVlm: '1', nRequestsUsed: 5_000, nRequestsCap: 10_000, nRequestsSurplus: 10_000 },
      80,
    );
    assert.equal(r.totalAllowance, 20_000);
    assert.equal(r.utilisationPercent, 25);
    assert.equal(r.remainingQuotaPercent, 75);
    assert.equal(r.status, 'OK');
  });

  it('handles a zero allowance without dividing by zero', () => {
    const r = computeRateLimitUtilisation({ cumVlm: '0', nRequestsUsed: 0, nRequestsCap: 0, nRequestsSurplus: 0 });
    assert.equal(r.utilisationPercent, 0);
    assert.equal(r.remainingQuotaPercent, 0);
  });
});

describe('audit address parsing', () => {
  it('splits comma separated addresses, lowercases, and dedupes', () => {
    const list = parseAddressList(A1, `${A2.toUpperCase().replace('0X', '0x')},${A1}`, undefined);
    assert.deepEqual(list, [A1, A2]);
  });

  it('rejects malformed addresses', () => {
    assert.throws(() => parseAddressList('0x123'), /Invalid audit address/);
  });
});

describe('multi-address audit aggregation', () => {
  const accounts: Record<string, FakeAccount> = {
    [A1]: {
      agents: [
        { address: AGENT, name: 'mm-bot', validUntil: NOW + 60 * DAY },
        { address: A3, name: '', validUntil: null },
      ],
      rate: { cumVlm: '1000', nRequestsUsed: 100, nRequestsCap: 11_000, nRequestsSurplus: 0 },
      equity: '250.5',
    },
    [A2]: {
      agents: [{ address: AGENT, name: 'grid', validUntil: NOW + 3 * DAY }],
      rate: { cumVlm: '10', nRequestsUsed: 9_500, nRequestsCap: 10_010, nRequestsSurplus: 0 },
    },
    [A3]: { agents: [], rate: { cumVlm: '0', nRequestsUsed: 0, nRequestsCap: 10_000, nRequestsSurplus: 0 } },
  };

  it('aggregates accounts, agent statuses, and warnings', async () => {
    const report = await auditAccounts([A1, A2, A3], { nowMs: NOW }, fakeClient(accounts));
    assert.equal(report.accounts.length, 3);
    assert.equal(report.summary.agents, 3);
    assert.equal(report.summary.ok, 1);
    assert.equal(report.summary.noExpiry, 1);
    assert.equal(report.summary.expiringSoon, 1);
    assert.equal(report.summary.nearCap, 1);
    assert.equal(report.summary.accountsWithWarnings, 1);
    assert.equal(report.hasWarnings, true);

    const [a1, a2, a3] = report.accounts;
    assert.equal(a1!.agentStatus, 'OK');
    assert.equal(a1!.readiness, 'READY');
    assert.equal(a1!.perpAccountValueUsd, 250.5);
    assert.equal(a2!.agentStatus, 'EXPIRING_SOON');
    assert.equal(a2!.readiness, 'ATTENTION');
    assert.equal(a2!.warnings.length, 2);
    assert.equal(a3!.agentStatus, 'NONE');
    assert.equal(a3!.readiness, 'NO_AGENTS');
  });

  it('follows agent and subaccount addresses to their master account', async () => {
    const calls: string[] = [];
    const client = fakeClient(
      {
        [AGENT]: { role: { role: 'agent', data: { user: A1 } } },
        [A1]: accounts[A1]!,
      },
      calls,
    );
    const report = await auditAccounts([AGENT], { nowMs: NOW }, client);
    assert.equal(report.accounts[0]!.role, 'agent');
    assert.equal(report.accounts[0]!.parentAddress, A1);
    assert.equal(report.accounts[0]!.auditAddress, A1);
    assert.equal(report.accounts[0]!.agents.length, 2);
    assert.ok(calls.includes(`agents:${A1}`));
  });

  it('records lookup failures as warnings without aborting the batch', async () => {
    const report = await auditAccounts([A1, A2], { nowMs: NOW }, fakeClient({ ...accounts, [A2]: { fail: true } }));
    assert.equal(report.accounts.length, 2);
    assert.equal(report.accounts[1]!.error, 'upstream unavailable');
    assert.equal(report.summary.errors, 1);
    assert.equal(report.hasWarnings, true);
  });

  it('validates warn thresholds', async () => {
    await assert.rejects(() => auditAccounts([A1], { warnDays: -1 }, fakeClient(accounts)), /warn-days/);
    await assert.rejects(() => auditAccounts([A1], { warnUsagePct: 0 }, fakeClient(accounts)), /warn-usage/);
    await assert.rejects(() => auditAccounts([], {}, fakeClient(accounts)), /Missing wallet address/);
  });
});

describe('audit exit behaviour', () => {
  it('returns exit code 2 only with --fail-on-warn and warnings present', async () => {
    const warn = await auditAccounts(
      [A2],
      { nowMs: NOW },
      fakeClient({ [A2]: { agents: [{ address: AGENT, name: 'grid', validUntil: NOW - DAY }] } }),
    );
    const clean = await auditAccounts([A1], { nowMs: NOW }, fakeClient({ [A1]: {} }));
    assert.equal(warn.accounts[0]!.agentStatus, 'EXPIRED');
    assert.equal(auditExitCode(warn, true), 2);
    assert.equal(auditExitCode(warn, false), 0);
    assert.equal(auditExitCode(clean, true), 0);
  });

  it('exits 1 from the CLI for invalid addresses and 0 for help', async () => {
    const run = (args: string[]) =>
      new Promise<number>((resolve) => {
        execFile(process.execPath, ['dist/src/cli.js', ...args], (err) => {
          resolve(err ? ((err as { code?: number }).code ?? 1) : 0);
        });
      });
    assert.equal(await run(['audit', '0x123']), 1);
    assert.equal(await run(['audit', '--format', 'xml', A1]), 1);
    assert.equal(await run(['--help']), 0);
  });
});

describe('audit exports', () => {
  const client = () =>
    fakeClient({
      [A1]: {
        agents: [
          { address: AGENT, name: 'mm, bot', validUntil: NOW + 60 * DAY },
          { address: A3, name: 'old', validUntil: NOW - DAY },
        ],
        rate: { cumVlm: '1000', nRequestsUsed: 100, nRequestsCap: 11_000, nRequestsSurplus: 0 },
      },
      [A2]: {},
    });

  it('resolves export formats from flags and file extensions', () => {
    assert.equal(resolveExportFormat(undefined, 'audit.csv'), 'csv');
    assert.equal(resolveExportFormat(undefined, 'audit.jsonl'), 'jsonl');
    assert.equal(resolveExportFormat(undefined, 'audit.out'), 'json');
    assert.equal(resolveExportFormat('CSV', 'audit.json'), 'csv');
    assert.throws(() => resolveExportFormat('xml', undefined), /Invalid --format/);
  });

  it('serialises CSV with one row per agent and escapes commas', async () => {
    const report = await auditAccounts([A1, A2], { nowMs: NOW }, client());
    const csv = auditToCsv(report);
    const lines = csv.trim().split('\n');
    assert.equal(lines.length, 1 + 2 + 1);
    assert.match(lines[0]!, /^account,audit_account,role,readiness,agent_status,agent_address/);
    assert.ok(csv.includes('"mm, bot"'));
    assert.ok(lines[2]!.includes('EXPIRED'));
    assert.ok(lines[3]!.startsWith(`${A2},${A2},user,NO_AGENTS,NONE,,,,`));
  });

  it('serialises JSON and JSONL', async () => {
    const report = await auditAccounts([A1, A2], { nowMs: NOW }, client());
    const json = JSON.parse(serialiseAudit(report, 'json'));
    assert.equal(json.accounts.length, 2);
    assert.equal(json.summary.expired, 1);
    const jsonl = serialiseAudit(report, 'jsonl').trim().split('\n');
    assert.equal(jsonl.length, 2);
    assert.equal(JSON.parse(jsonl[1]!).address, A2);
  });

  it('writes export files to disk', async () => {
    const report = await auditAccounts([A1, A2], { nowMs: NOW }, client());
    const dir = await mkdtemp(join(tmpdir(), 'hl-audit-'));
    for (const format of ['csv', 'json', 'jsonl'] as const) {
      const file = join(dir, `audit.${format}`);
      await writeAuditExport(report, file, format);
      const text = await readFile(file, 'utf8');
      assert.equal(text, serialiseAudit(report, format));
    }
  });
});
