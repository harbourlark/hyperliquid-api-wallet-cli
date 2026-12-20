import type { AgentSlotSummary, AgentStatus, AgentWalletSummary, BuilderFeeSummary } from './types.js';

const ADDRESS_RE = /^0x[a-fA-F0-9]{40}$/;

export function isValidAddress(value: string): boolean {
  return ADDRESS_RE.test(value.trim());
}

export function assertAddress(value: string, label = 'address'): string {
  const trimmed = value.trim();
  if (!isValidAddress(trimmed)) {
    throw new Error(`Invalid ${label}: expected a 42-character 0x hex address, received "${value}".`);
  }
  return trimmed.toLowerCase();
}

export function toNumber(value: string | number | null | undefined): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'string') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

export function formatUsd(value: number): string {
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(2)}M`;
  return `${sign}$${abs.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function formatInt(value: number): string {
  return Math.round(value).toLocaleString('en-US');
}

export function formatPct(value: number, decimals = 2): string {
  return `${value.toFixed(decimals)}%`;
}

export function shortenAddress(address: string): string {
  if (address.length <= 14) return address;
  return `${address.slice(0, 8)}...${address.slice(-6)}`;
}

export function formatBuilderFee(builder: string, tenthsOfBps: number): BuilderFeeSummary {
  const safe = Number.isFinite(tenthsOfBps) && tenthsOfBps >= 0 ? tenthsOfBps : 0;
  const maxFeeBps = safe / 10;
  const maxFeePercent = maxFeeBps / 100;
  return {
    builder: builder.toLowerCase(),
    maxFeeTenthsOfBps: safe,
    maxFeeBps,
    maxFeePercent,
  };
}

export function buildAgentNameWithExpiry(
  baseName: string | undefined,
  validDays: number | undefined,
  nowMs = Date.now(),
): { agentName: string | undefined; validUntilMs: number | null } {
  const cleaned = baseName?.trim() ?? '';
  if (validDays === undefined) {
    return {
      agentName: cleaned.length > 0 ? cleaned : undefined,
      validUntilMs: null,
    };
  }
  if (!Number.isFinite(validDays) || validDays <= 0 || validDays > 180) {
    throw new Error(`Invalid validDays (${validDays}): Hyperliquid agent wallets support between 1 and 180 days.`);
  }
  const validUntilMs = Math.floor(nowMs + validDays * 86_400_000);
  const suffix = `valid_until ${validUntilMs}`;
  const agentName = cleaned.length > 0 ? `${cleaned} ${suffix}` : suffix;
  return { agentName, validUntilMs };
}

export function summariseAgentWallet(
  raw: { address: string; name: string; validUntil: number | null },
  nowMs = Date.now(),
): AgentWalletSummary {
  const name = raw.name ?? '';
  const isNamed = name.trim().length > 0;
  const validUntilMs = typeof raw.validUntil === 'number' && Number.isFinite(raw.validUntil)
    ? raw.validUntil
    : null;

  let daysRemaining: number | null = null;
  let status: AgentStatus = 'no-expiry';
  if (validUntilMs !== null) {
    const diffMs = validUntilMs - nowMs;
    daysRemaining = Number((diffMs / 86_400_000).toFixed(1));
    if (diffMs <= 0) {
      status = 'expired';
    } else if (daysRemaining <= 14) {
      status = 'expiring-soon';
    } else {
      status = 'active';
    }
  }

  return {
    address: raw.address.toLowerCase(),
    name: isNamed ? name : '(unnamed)',
    isNamed,
    validUntilMs,
    validUntilIso: validUntilMs !== null ? new Date(validUntilMs).toISOString() : null,
    daysRemaining,
    status,
  };
}

export function calculateAgentSlots(agents: AgentWalletSummary[]): AgentSlotSummary {
  const active = agents.filter((a) => a.status !== 'expired');
  const namedUsed = active.filter((a) => a.isNamed).length;
  const unnamedUsed = active.filter((a) => !a.isNamed).length;
  const namedMax = 3;
  const unnamedMax = 1;
  return {
    namedUsed,
    namedMax,
    unnamedUsed,
    unnamedMax,
    canAddNamed: namedUsed < namedMax,
    canAddUnnamed: unnamedUsed < unnamedMax,
  };
}

export function renderTable(headers: string[], rows: string[][]): string {
  const widths = headers.map((h, i) =>
    Math.max(h.length, ...rows.map((r) => (r[i] ?? '').length)),
  );
  const sep = widths.map((w) => '-'.repeat(w)).join('  ');
  const fmtRow = (cols: string[]) =>
    cols.map((c, i) => c.padEnd(widths[i] ?? c.length)).join('  ');
  return [fmtRow(headers), sep, ...rows.map(fmtRow)].join('\n');
}
