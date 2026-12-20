import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  assertAddress,
  buildAgentNameWithExpiry,
  calculateAgentSlots,
  formatBuilderFee,
  isValidAddress,
  summariseAgentWallet,
} from '../src/format.js';
import {
  approveAgentWallet,
  buildRateLimitReport,
  createSubaccount,
  renameSubaccount,
  transferSubaccountFunds,
} from '../src/wallet-ops.js';
import { parseArgs } from '../src/cli.js';

const SAMPLE_ADDR = '0x2449922cb820e0cf5b51daf84341019157431c74';
const SAMPLE_SUB = '0x76deb8e3504efec99c49b7ee7b8e5de5cffb70a3';

describe('address validation', () => {
  it('accepts valid 42-character 0x hex addresses', () => {
    assert.equal(isValidAddress(SAMPLE_ADDR), true);
    assert.equal(assertAddress('0x' + SAMPLE_ADDR.slice(2).toUpperCase()), SAMPLE_ADDR);
  });

  it('rejects malformed addresses', () => {
    assert.equal(isValidAddress('0x1234'), false);
    assert.throws(() => assertAddress('not-an-address'), /Invalid address/);
  });
});

describe('agent wallet expiry and slots', () => {
  it('builds valid_until suffix within 180-day limit', () => {
    const now = 1_766_000_000_000;
    const built = buildAgentNameWithExpiry('mm-bot', 90, now);
    assert.equal(built.validUntilMs, now + 90 * 86_400_000);
    assert.equal(built.agentName, `mm-bot valid_until ${built.validUntilMs}`);
  });

  it('rejects validDays above 180', () => {
    assert.throws(() => buildAgentNameWithExpiry('mm-bot', 181), /between 1 and 180 days/);
  });

  it('classifies active, expiring-soon, expired, and no-expiry agents', () => {
    const now = 1_766_000_000_000;
    const active = summariseAgentWallet({ address: SAMPLE_ADDR, name: 'bot-1', validUntil: now + 60 * 86_400_000 }, now);
    const soon = summariseAgentWallet({ address: SAMPLE_ADDR, name: 'bot-2', validUntil: now + 5 * 86_400_000 }, now);
    const expired = summariseAgentWallet({ address: SAMPLE_ADDR, name: 'old', validUntil: now - 86_400_000 }, now);
    const unnamed = summariseAgentWallet({ address: SAMPLE_ADDR, name: '', validUntil: null }, now);

    assert.equal(active.status, 'active');
    assert.equal(soon.status, 'expiring-soon');
    assert.equal(expired.status, 'expired');
    assert.equal(unnamed.status, 'no-expiry');
    assert.equal(unnamed.isNamed, false);

    const slots = calculateAgentSlots([active, soon, expired, unnamed]);
    assert.equal(slots.namedUsed, 2);
    assert.equal(slots.unnamedUsed, 1);
    assert.equal(slots.canAddNamed, true);
    assert.equal(slots.canAddUnnamed, false);
  });
});

describe('builder fee formatting', () => {
  it('converts tenths of a basis point into bps and percent', () => {
    const summary = formatBuilderFee(SAMPLE_ADDR, 10);
    assert.equal(summary.maxFeeTenthsOfBps, 10);
    assert.equal(summary.maxFeeBps, 1);
    assert.equal(summary.maxFeePercent, 0.01);
  });
});

describe('rate-limit budget calculation', () => {
  it('computes remaining headroom and utilisation percent', () => {
    const report = buildRateLimitReport('mainnet', SAMPLE_ADDR, {
      cumVlm: '20897589.60',
      nRequestsUsed: 27870,
      nRequestsCap: 20907589,
      nRequestsSurplus: 0,
    });
    assert.equal(report.requestsRemaining, 20907589 - 27870);
    assert.equal(report.utilisationPercent, 0.13);
  });
});

describe('dry-run safety guards', () => {
  it('previews approve-agent without broadcasting by default', async () => {
    const res = await approveAgentWallet({ agentAddress: SAMPLE_ADDR, name: 'grid-bot', validDays: 30 }, { testnet: true });
    assert.equal(res.mode, 'dry-run');
    assert.equal(res.network, 'testnet');
    assert.equal(res.action, 'approveApiWallet');
    assert.match(String(res.params.agentName), /^grid-bot valid_until \d+$/);
  });

  it('previews create-subaccount, rename-subaccount, and transfer without broadcasting', async () => {
    const c = await createSubaccount({ name: 'arb-desk' }, { testnet: true });
    assert.equal(c.mode, 'dry-run');
    assert.equal(c.action, 'createSubAccount');

    const r = await renameSubaccount({ subAccountUser: SAMPLE_SUB, name: 'arb-desk-v2' }, { testnet: true });
    assert.equal(r.mode, 'dry-run');
    assert.equal(r.action, 'renameSubAccount');

    const t = await transferSubaccountFunds({ subAccountUser: SAMPLE_SUB, amount: 250, direction: 'deposit' }, { testnet: true });
    assert.equal(t.mode, 'dry-run');
    assert.equal(t.action, 'transferUsdToOrFromSubAccount');
    assert.equal(t.params.isDeposit, true);
  });

  it('refuses live execution without HL_PRIVATE_KEY', async () => {
    const prev = process.env.HL_PRIVATE_KEY;
    delete process.env.HL_PRIVATE_KEY;
    try {
      await assert.rejects(
        () => createSubaccount({ name: 'should-fail', live: true }, { testnet: true }),
        /HL_PRIVATE_KEY/,
      );
    } finally {
      if (prev !== undefined) process.env.HL_PRIVATE_KEY = prev;
    }
  });
});

describe('CLI argument parsing', () => {
  it('parses subcommand, positionals, boolean flags, and value flags', () => {
    const parsed = parseArgs(['inspect', SAMPLE_ADDR, '--testnet', '--json', '--builder=0x1111111111111111111111111111111111111111']);
    assert.equal(parsed.command, 'inspect');
    assert.deepEqual(parsed.positionals, [SAMPLE_ADDR]);
    assert.equal(parsed.flags.testnet, true);
    assert.equal(parsed.flags.json, true);
    assert.equal(parsed.flags.builder, '0x1111111111111111111111111111111111111111');
  });
});
