import { writeFile } from 'node:fs/promises';
import { RestClient } from '@siebly/hyperliquid-api';
import { assertAddress, calculateAgentSlots, summariseAgentWallet, toNumber } from './format.js';
import type {
  AgentSlotSummary,
  AgentWalletSummary,
  ClientConfig,
  Network,
} from './types.js';

export type AuditAgentStatus = 'OK' | 'EXPIRING_SOON' | 'EXPIRED' | 'NONE';
export type AuditRateLimitStatus = 'OK' | 'NEAR_CAP';
export type AuditReadiness = 'READY' | 'NO_AGENTS' | 'ATTENTION' | 'FOLLOW_MASTER' | 'NOT_FOUND';
export type AuditExportFormat = 'csv' | 'json' | 'jsonl';

export interface AuditOptions extends ClientConfig {
  warnDays?: number;
  warnUsagePct?: number;
  nowMs?: number;
}

export interface AuditAgentEntry extends AgentWalletSummary {
  auditStatus: AuditAgentStatus;
}

export interface AuditAccountResult {
  address: string;
  role: string;
  parentAddress: string | null;
  auditAddress: string;
  readiness: AuditReadiness;
  perpAccountValueUsd: number;
  agents: AuditAgentEntry[];
  agentSlots: AgentSlotSummary;
  agentStatus: AuditAgentStatus;
  nextExpiryIso: string | null;
  nextExpiryDays: number | null;
  cumulativeVolumeUsd: number;
  requestsUsed: number;
  requestsCap: number;
  requestsSurplus: number;
  totalAllowance: number;
  requestsRemaining: number;
  utilisationPercent: number;
  remainingQuotaPercent: number;
  rateLimitStatus: AuditRateLimitStatus;
  warnings: string[];
  error: string | null;
}

export interface AuditSummary {
  accounts: number;
  agents: number;
  ok: number;
  expiringSoon: number;
  expired: number;
  noExpiry: number;
  nearCap: number;
  accountsWithWarnings: number;
  errors: number;
}

export interface AuditReport {
  network: Network;
  generatedAtIso: string;
  warnDays: number;
  warnUsagePct: number;
  accounts: AuditAccountResult[];
  summary: AuditSummary;
  hasWarnings: boolean;
}

/** Minimal read-only surface of the SDK client used by the audit. */
export interface AuditReadClient {
  getUserRole(params: { user: string }): Promise<unknown>;
  getExtraAgents(params: { user: string }): Promise<unknown>;
  getUserRateLimit(params: { user: string }): Promise<{
    cumVlm: string;
    nRequestsUsed: number;
    nRequestsCap: number;
    nRequestsSurplus: number;
  }>;
  getPerpAccountSummary(params: { user: string }): Promise<{ marginSummary?: { accountValue?: string } } | null>;
}

export const DEFAULT_WARN_DAYS = 14;
export const DEFAULT_WARN_USAGE_PCT = 80;
export const AUDIT_WARN_EXIT_CODE = 2;

/**
 * Builds a client that never loads a private key, so audit mode stays strictly read-only
 * even when HL_PRIVATE_KEY is present in the environment.
 */
export function createReadOnlyAuditClient(config: ClientConfig = {}): RestClient {
  return new RestClient({ testnet: Boolean(config.testnet) });
}

export function parseAddressList(...inputs: Array<string | undefined>): string[] {
  const out: string[] = [];
  for (const input of inputs) {
    if (!input) continue;
    for (const part of input.split(/[,\s]+/)) {
      if (!part.trim()) continue;
      const addr = assertAddress(part, 'audit address');
      if (!out.includes(addr)) out.push(addr);
    }
  }
  return out;
}

export function classifyAuditAgent(
  validUntilMs: number | null,
  nowMs: number,
  warnDays: number = DEFAULT_WARN_DAYS,
): AuditAgentStatus {
  if (validUntilMs === null || !Number.isFinite(validUntilMs)) return 'NONE';
  if (validUntilMs <= nowMs) return 'EXPIRED';
  const days = (validUntilMs - nowMs) / 86_400_000;
  return days <= warnDays ? 'EXPIRING_SOON' : 'OK';
}

export function worstAgentStatus(statuses: AuditAgentStatus[]): AuditAgentStatus {
  if (statuses.includes('EXPIRED')) return 'EXPIRED';
  if (statuses.includes('EXPIRING_SOON')) return 'EXPIRING_SOON';
  if (statuses.includes('OK')) return 'OK';
  return 'NONE';
}

export interface RateLimitUtilisation {
  cumulativeVolumeUsd: number;
  requestsUsed: number;
  requestsCap: number;
  requestsSurplus: number;
  totalAllowance: number;
  requestsRemaining: number;
  utilisationPercent: number;
  remainingQuotaPercent: number;
  status: AuditRateLimitStatus;
}

export function computeRateLimitUtilisation(
  raw: { cumVlm: string; nRequestsUsed: number; nRequestsCap: number; nRequestsSurplus: number },
  warnUsagePct: number = DEFAULT_WARN_USAGE_PCT,
): RateLimitUtilisation {
  const cumulativeVolumeUsd = toNumber(raw.cumVlm);
  const requestsUsed = toNumber(raw.nRequestsUsed);
  const requestsCap = toNumber(raw.nRequestsCap);
  const requestsSurplus = toNumber(raw.nRequestsSurplus);
  const totalAllowance = requestsCap + requestsSurplus;
  const requestsRemaining = Math.max(0, totalAllowance - requestsUsed);
  const utilisationPercent = totalAllowance > 0 ? Number(((requestsUsed / totalAllowance) * 100).toFixed(2)) : 0;
  const remainingQuotaPercent =
    totalAllowance > 0 ? Number(((requestsRemaining / totalAllowance) * 100).toFixed(2)) : 0;
  return {
    cumulativeVolumeUsd,
    requestsUsed,
    requestsCap,
    requestsSurplus,
    totalAllowance,
    requestsRemaining,
    utilisationPercent,
    remainingQuotaPercent,
    status: utilisationPercent >= warnUsagePct ? 'NEAR_CAP' : 'OK',
  };
}

function readRole(roleResp: unknown): { role: string; parent: string | null } {
  if (!roleResp || typeof roleResp !== 'object') return { role: 'unknown', parent: null };
  const obj = roleResp as Record<string, unknown>;
  const role = typeof obj.role === 'string' ? obj.role : 'unknown';
  const data = obj.data && typeof obj.data === 'object' ? (obj.data as Record<string, unknown>) : null;
  if (role === 'agent' && data && typeof data.user === 'string') return { role, parent: data.user.toLowerCase() };
  if (role === 'subAccount' && data && typeof data.master === 'string') {
    return { role, parent: data.master.toLowerCase() };
  }
  return { role, parent: null };
}

function validateThresholds(warnDays: number, warnUsagePct: number): void {
  if (!Number.isFinite(warnDays) || warnDays < 0) {
    throw new Error(`Invalid --warn-days (${warnDays}): expected a number of days of 0 or more.`);
  }
  if (!Number.isFinite(warnUsagePct) || warnUsagePct <= 0 || warnUsagePct > 100) {
    throw new Error(`Invalid --warn-usage (${warnUsagePct}): expected a percentage above 0 and up to 100.`);
  }
}

async function auditOneAccount(
  client: AuditReadClient,
  address: string,
  warnDays: number,
  warnUsagePct: number,
  nowMs: number,
): Promise<AuditAccountResult> {
  const base: AuditAccountResult = {
    address,
    role: 'unknown',
    parentAddress: null,
    auditAddress: address,
    readiness: 'NOT_FOUND',
    perpAccountValueUsd: 0,
    agents: [],
    agentSlots: calculateAgentSlots([]),
    agentStatus: 'NONE',
    nextExpiryIso: null,
    nextExpiryDays: null,
    cumulativeVolumeUsd: 0,
    requestsUsed: 0,
    requestsCap: 0,
    requestsSurplus: 0,
    totalAllowance: 0,
    requestsRemaining: 0,
    utilisationPercent: 0,
    remainingQuotaPercent: 0,
    rateLimitStatus: 'OK',
    warnings: [],
    error: null,
  };

  try {
    const { role, parent } = readRole(await client.getUserRole({ user: address }));
    const auditAddress = (role === 'agent' || role === 'subAccount') && parent ? parent : address;

    const [agentsRaw, rateRaw, perp] = await Promise.all([
      client.getExtraAgents({ user: auditAddress }),
      client.getUserRateLimit({ user: auditAddress }),
      client.getPerpAccountSummary({ user: auditAddress }).catch(() => null),
    ]);

    const agents: AuditAgentEntry[] = (Array.isArray(agentsRaw) ? agentsRaw : []).map((a) => {
      const summary = summariseAgentWallet(a as { address: string; name: string; validUntil: number | null }, nowMs);
      return { ...summary, auditStatus: classifyAuditAgent(summary.validUntilMs, nowMs, warnDays) };
    });
    const rl = computeRateLimitUtilisation(rateRaw, warnUsagePct);
    const agentStatus = worstAgentStatus(agents.map((a) => a.auditStatus));

    const upcoming = agents
      .filter((a) => a.validUntilMs !== null && a.auditStatus !== 'EXPIRED')
      .sort((a, b) => (a.validUntilMs ?? 0) - (b.validUntilMs ?? 0))[0];

    const warnings: string[] = [];
    for (const a of agents) {
      if (a.auditStatus === 'EXPIRED') {
        warnings.push(`API wallet ${a.name} (${a.address}) expired on ${a.validUntilIso}.`);
      } else if (a.auditStatus === 'EXPIRING_SOON') {
        warnings.push(
          `API wallet ${a.name} (${a.address}) expires in ${a.daysRemaining} days (${a.validUntilIso}).`,
        );
      }
    }
    if (rl.status === 'NEAR_CAP') {
      warnings.push(
        `API rate-limit usage is ${rl.utilisationPercent}% of the allowance (warning threshold ${warnUsagePct}%).`,
      );
    }

    let readiness: AuditReadiness;
    if (role === 'missing') readiness = 'NOT_FOUND';
    else if (agentStatus === 'EXPIRED' || agentStatus === 'EXPIRING_SOON' || rl.status === 'NEAR_CAP') {
      readiness = 'ATTENTION';
    } else if (agents.length === 0) readiness = 'NO_AGENTS';
    else readiness = 'READY';
    if (role === 'missing') warnings.push('Address has no Hyperliquid account record yet.');

    return {
      ...base,
      role,
      parentAddress: parent,
      auditAddress,
      readiness,
      perpAccountValueUsd: toNumber(perp?.marginSummary?.accountValue),
      agents,
      agentSlots: calculateAgentSlots(agents),
      agentStatus,
      nextExpiryIso: upcoming?.validUntilIso ?? null,
      nextExpiryDays: upcoming?.daysRemaining ?? null,
      cumulativeVolumeUsd: rl.cumulativeVolumeUsd,
      requestsUsed: rl.requestsUsed,
      requestsCap: rl.requestsCap,
      requestsSurplus: rl.requestsSurplus,
      totalAllowance: rl.totalAllowance,
      requestsRemaining: rl.requestsRemaining,
      utilisationPercent: rl.utilisationPercent,
      remainingQuotaPercent: rl.remainingQuotaPercent,
      rateLimitStatus: rl.status,
      warnings,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ...base, readiness: 'NOT_FOUND', error: message, warnings: [`Lookup failed: ${message}`] };
  }
}

export function summariseAudit(accounts: AuditAccountResult[]): { summary: AuditSummary; hasWarnings: boolean } {
  const allAgents = accounts.flatMap((a) => a.agents);
  const summary: AuditSummary = {
    accounts: accounts.length,
    agents: allAgents.length,
    ok: allAgents.filter((a) => a.auditStatus === 'OK').length,
    expiringSoon: allAgents.filter((a) => a.auditStatus === 'EXPIRING_SOON').length,
    expired: allAgents.filter((a) => a.auditStatus === 'EXPIRED').length,
    noExpiry: allAgents.filter((a) => a.auditStatus === 'NONE').length,
    nearCap: accounts.filter((a) => a.rateLimitStatus === 'NEAR_CAP').length,
    accountsWithWarnings: accounts.filter((a) => a.warnings.length > 0).length,
    errors: accounts.filter((a) => a.error !== null).length,
  };
  return { summary, hasWarnings: summary.accountsWithWarnings > 0 };
}

export async function auditAccounts(
  addresses: string[],
  options: AuditOptions = {},
  existingClient?: AuditReadClient,
): Promise<AuditReport> {
  const warnDays = options.warnDays ?? DEFAULT_WARN_DAYS;
  const warnUsagePct = options.warnUsagePct ?? DEFAULT_WARN_USAGE_PCT;
  validateThresholds(warnDays, warnUsagePct);
  const nowMs = options.nowMs ?? Date.now();
  const network: Network = options.testnet ? 'testnet' : 'mainnet';
  const list = parseAddressList(...addresses);
  if (list.length === 0) {
    throw new Error('Missing wallet address. Usage: hl-wallet audit <0x...> [--addresses 0x...,0x...]');
  }
  const client = existingClient ?? (createReadOnlyAuditClient(options) as unknown as AuditReadClient);

  const accounts: AuditAccountResult[] = [];
  for (const address of list) {
    accounts.push(await auditOneAccount(client, address, warnDays, warnUsagePct, nowMs));
  }
  const { summary, hasWarnings } = summariseAudit(accounts);
  return {
    network,
    generatedAtIso: new Date(nowMs).toISOString(),
    warnDays,
    warnUsagePct,
    accounts,
    summary,
    hasWarnings,
  };
}

export function auditExitCode(report: AuditReport, failOnWarn: boolean): number {
  return failOnWarn && report.hasWarnings ? AUDIT_WARN_EXIT_CODE : 0;
}

export function resolveExportFormat(format: string | undefined, outPath: string | undefined): AuditExportFormat {
  if (format !== undefined) {
    const f = format.toLowerCase();
    if (f === 'csv' || f === 'json' || f === 'jsonl') return f;
    throw new Error(`Invalid --format "${format}": expected csv, json, or jsonl.`);
  }
  const lower = (outPath ?? '').toLowerCase();
  if (lower.endsWith('.csv')) return 'csv';
  if (lower.endsWith('.jsonl') || lower.endsWith('.ndjson')) return 'jsonl';
  return 'json';
}

const CSV_COLUMNS = [
  'account',
  'audit_account',
  'role',
  'readiness',
  'agent_status',
  'agent_address',
  'agent_name',
  'agent_audit_status',
  'days_remaining',
  'valid_until_utc',
  'cumulative_volume_usd',
  'requests_used',
  'requests_cap',
  'requests_surplus',
  'requests_remaining',
  'utilisation_pct',
  'remaining_quota_pct',
  'rate_limit_status',
  'warnings',
] as const;

function csvCell(value: string | number | null): string {
  const s = value === null || value === undefined ? '' : String(value);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function auditToCsv(report: AuditReport): string {
  const lines = [CSV_COLUMNS.join(',')];
  for (const acc of report.accounts) {
    const common = (agent: AuditAgentEntry | null): Array<string | number | null> => [
      acc.address,
      acc.auditAddress,
      acc.role,
      acc.readiness,
      acc.agentStatus,
      agent ? agent.address : null,
      agent ? agent.name : null,
      agent ? agent.auditStatus : null,
      agent ? agent.daysRemaining : null,
      agent ? agent.validUntilIso : null,
      acc.cumulativeVolumeUsd,
      acc.requestsUsed,
      acc.requestsCap,
      acc.requestsSurplus,
      acc.requestsRemaining,
      acc.utilisationPercent,
      acc.remainingQuotaPercent,
      acc.rateLimitStatus,
      acc.warnings.join(' | '),
    ];
    if (acc.agents.length === 0) {
      lines.push(common(null).map(csvCell).join(','));
    } else {
      for (const agent of acc.agents) lines.push(common(agent).map(csvCell).join(','));
    }
  }
  return lines.join('\n') + '\n';
}

export function serialiseAudit(report: AuditReport, format: AuditExportFormat): string {
  if (format === 'csv') return auditToCsv(report);
  if (format === 'jsonl') return report.accounts.map((a) => JSON.stringify(a)).join('\n') + '\n';
  return JSON.stringify(report, null, 2) + '\n';
}

export async function writeAuditExport(report: AuditReport, outPath: string, format: AuditExportFormat): Promise<void> {
  await writeFile(outPath, serialiseAudit(report, format), 'utf8');
}
