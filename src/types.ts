export type Network = 'mainnet' | 'testnet';

export interface ClientConfig {
  testnet?: boolean;
  privateKey?: string;
  walletAddress?: string;
}

export type AgentStatus = 'active' | 'expiring-soon' | 'expired' | 'no-expiry';

export interface AgentWalletSummary {
  address: string;
  name: string;
  isNamed: boolean;
  validUntilMs: number | null;
  validUntilIso: string | null;
  daysRemaining: number | null;
  status: AgentStatus;
}

export interface AgentSlotSummary {
  namedUsed: number;
  namedMax: number;
  unnamedUsed: number;
  unnamedMax: number;
  canAddNamed: boolean;
  canAddUnnamed: boolean;
}

export interface AgentListReport {
  network: Network;
  address: string;
  role: string;
  parentUser: string | null;
  agents: AgentWalletSummary[];
  slots: AgentSlotSummary;
}

export interface SubaccountSpotSummary {
  coin: string;
  total: number;
  hold: number;
}

export interface SubaccountSummary {
  address: string;
  name: string;
  master: string;
  perpAccountValueUsd: number;
  withdrawableUsd: number;
  totalNtlPosUsd: number;
  openPositionsCount: number;
  spotBalances: SubaccountSpotSummary[];
}

export interface SubaccountListReport {
  network: Network;
  address: string;
  role: string;
  masterPerpAccountValueUsd: number;
  subaccountsTotalPerpValueUsd: number;
  combinedPerpAccountValueUsd: number;
  subaccounts: SubaccountSummary[];
}

export interface BuilderFeeSummary {
  builder: string;
  maxFeeTenthsOfBps: number;
  maxFeeBps: number;
  maxFeePercent: number;
}

export interface BuilderListReport {
  network: Network;
  address: string;
  approvedBuilders: BuilderFeeSummary[];
  queriedBuilder: BuilderFeeSummary | null;
}

export interface RateLimitBudgetReport {
  network: Network;
  address: string;
  cumulativeVolumeUsd: number;
  requestsUsed: number;
  requestsCap: number;
  requestsSurplus: number;
  requestsRemaining: number;
  utilisationPercent: number;
  estimatedVolumeForNext10kRequestsUsd: number;
}

export interface AccountInspectReport {
  network: Network;
  address: string;
  role: string;
  parentAddress: string | null;
  abstraction: string | null;
  perpAccountValueUsd: number;
  withdrawableUsd: number;
  openPositionsCount: number;
  spotTokensCount: number;
  rateLimit: RateLimitBudgetReport;
  agents: AgentWalletSummary[];
  agentSlots: AgentSlotSummary;
  subaccountsCount: number;
  subaccountsTotalPerpValueUsd: number;
  approvedBuilders: BuilderFeeSummary[];
  referralCumulativeVolumeUsd: number | null;
  builderRewardsUsd: number | null;
}

export interface PreTransferCheckReport {
  network: Network;
  source: string;
  destination: string;
  fee: string;
  isSanctioned: boolean;
  userExists: boolean;
  userHasSentTx: boolean;
}

export interface ActionPreviewResult<TParams = Record<string, unknown>, TResponse = unknown> {
  mode: 'dry-run' | 'live';
  network: Network;
  action: string;
  params: TParams;
  warnings: string[];
  response?: TResponse;
}
