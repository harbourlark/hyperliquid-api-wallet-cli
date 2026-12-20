import type { RestClient } from '@siebly/hyperliquid-api';
import { createHyperliquidClient } from './client.js';
import {
  assertAddress,
  buildAgentNameWithExpiry,
  calculateAgentSlots,
  formatBuilderFee,
  summariseAgentWallet,
  toNumber,
} from './format.js';
import type {
  AccountInspectReport,
  ActionPreviewResult,
  AgentListReport,
  BuilderFeeSummary,
  BuilderListReport,
  ClientConfig,
  Network,
  PreTransferCheckReport,
  RateLimitBudgetReport,
  SubaccountListReport,
  SubaccountSummary,
} from './types.js';

function extractParentAddress(roleResp: unknown): { role: string; parent: string | null } {
  if (!roleResp || typeof roleResp !== 'object') {
    return { role: 'unknown', parent: null };
  }
  const obj = roleResp as Record<string, unknown>;
  const role = typeof obj.role === 'string' ? obj.role : 'unknown';
  const data = obj.data && typeof obj.data === 'object' ? (obj.data as Record<string, unknown>) : null;
  if (role === 'agent' && data && typeof data.user === 'string') {
    return { role, parent: data.user.toLowerCase() };
  }
  if (role === 'subAccount' && data && typeof data.master === 'string') {
    return { role, parent: data.master.toLowerCase() };
  }
  return { role, parent: null };
}

export function buildRateLimitReport(
  network: Network,
  address: string,
  raw: { cumVlm: string; nRequestsUsed: number; nRequestsCap: number; nRequestsSurplus: number },
): RateLimitBudgetReport {
  const cumulativeVolumeUsd = toNumber(raw.cumVlm);
  const requestsUsed = toNumber(raw.nRequestsUsed);
  const requestsCap = toNumber(raw.nRequestsCap);
  const requestsSurplus = toNumber(raw.nRequestsSurplus);
  const totalAllowance = requestsCap + requestsSurplus;
  const requestsRemaining = Math.max(0, totalAllowance - requestsUsed);
  const utilisationPercent = totalAllowance > 0 ? Number(((requestsUsed / totalAllowance) * 100).toFixed(2)) : 0;
  // Hyperliquid grants 1 additional request per $1 of cumulative volume traded above the base cap.
  const estimatedVolumeForNext10kRequestsUsd = 10_000;

  return {
    network,
    address,
    cumulativeVolumeUsd,
    requestsUsed,
    requestsCap,
    requestsSurplus,
    requestsRemaining,
    utilisationPercent,
    estimatedVolumeForNext10kRequestsUsd,
  };
}

export async function getRateLimitBudget(
  addressInput: string,
  config: ClientConfig = {},
  existingClient?: RestClient,
): Promise<RateLimitBudgetReport> {
  const address = assertAddress(addressInput, 'wallet address');
  const { client, network } = existingClient
    ? { client: existingClient, network: (config.testnet ? 'testnet' : 'mainnet') as Network }
    : createHyperliquidClient(config);

  const raw = await client.getUserRateLimit({ user: address });
  return buildRateLimitReport(network, address, raw);
}

export async function listAgentWallets(
  addressInput: string,
  config: ClientConfig = {},
  existingClient?: RestClient,
): Promise<AgentListReport> {
  const address = assertAddress(addressInput, 'wallet address');
  const { client, network } = existingClient
    ? { client: existingClient, network: (config.testnet ? 'testnet' : 'mainnet') as Network }
    : createHyperliquidClient(config);

  const [roleRaw, agentsRaw] = await Promise.all([
    client.getUserRole({ user: address }),
    client.getExtraAgents({ user: address }),
  ]);

  const { role, parent } = extractParentAddress(roleRaw);
  const agents = (Array.isArray(agentsRaw) ? agentsRaw : []).map((a) => summariseAgentWallet(a));
  const slots = calculateAgentSlots(agents);

  return {
    network,
    address,
    role,
    parentUser: parent,
    agents,
    slots,
  };
}

export async function listSubaccounts(
  addressInput: string,
  config: ClientConfig & { allDexs?: boolean } = {},
  existingClient?: RestClient,
): Promise<SubaccountListReport> {
  const address = assertAddress(addressInput, 'wallet address');
  const { client, network } = existingClient
    ? { client: existingClient, network: (config.testnet ? 'testnet' : 'mainnet') as Network }
    : createHyperliquidClient(config);

  const [roleRaw, masterSummary, subsRaw] = await Promise.all([
    client.getUserRole({ user: address }),
    client.getPerpAccountSummary({ user: address }).catch(() => null),
    config.allDexs
      ? client.getSubAccountsWithAllDexStates({ user: address }).catch(() => null)
      : client.getSubAccounts({ user: address }).catch(() => null),
  ]);

  const { role } = extractParentAddress(roleRaw);
  const masterPerpAccountValueUsd = toNumber(masterSummary?.marginSummary?.accountValue);

  const subaccounts: SubaccountSummary[] = [];
  if (Array.isArray(subsRaw)) {
    for (const sub of subsRaw) {
      let perpAccountValueUsd = 0;
      let withdrawableUsd = 0;
      let totalNtlPosUsd = 0;
      let openPositionsCount = 0;

      if ('clearinghouseState' in sub && sub.clearinghouseState) {
        perpAccountValueUsd = toNumber(sub.clearinghouseState.marginSummary?.accountValue);
        withdrawableUsd = toNumber(sub.clearinghouseState.withdrawable);
        totalNtlPosUsd = toNumber(sub.clearinghouseState.marginSummary?.totalNtlPos);
        openPositionsCount = (sub.clearinghouseState.assetPositions ?? []).filter(
          (p) => Math.abs(toNumber(p.position?.szi)) > 0,
        ).length;
      } else if ('dexToClearinghouseState' in sub && Array.isArray(sub.dexToClearinghouseState)) {
        for (const [, state] of sub.dexToClearinghouseState) {
          perpAccountValueUsd += toNumber(state.marginSummary?.accountValue);
          withdrawableUsd += toNumber(state.withdrawable);
          totalNtlPosUsd += toNumber(state.marginSummary?.totalNtlPos);
          openPositionsCount += (state.assetPositions ?? []).filter(
            (p) => Math.abs(toNumber(p.position?.szi)) > 0,
          ).length;
        }
      }

      const spotBalances = (sub.spotState?.balances ?? [])
        .map((b) => ({
          coin: b.coin,
          total: toNumber(b.total),
          hold: toNumber(b.hold),
        }))
        .filter((b) => b.total > 0);

      subaccounts.push({
        address: sub.subAccountUser.toLowerCase(),
        name: sub.name || '(unnamed)',
        master: sub.master.toLowerCase(),
        perpAccountValueUsd,
        withdrawableUsd,
        totalNtlPosUsd,
        openPositionsCount,
        spotBalances,
      });
    }
  }

  const subaccountsTotalPerpValueUsd = subaccounts.reduce((acc, s) => acc + s.perpAccountValueUsd, 0);

  return {
    network,
    address,
    role,
    masterPerpAccountValueUsd,
    subaccountsTotalPerpValueUsd,
    combinedPerpAccountValueUsd: masterPerpAccountValueUsd + subaccountsTotalPerpValueUsd,
    subaccounts,
  };
}

export async function listApprovedBuilders(
  addressInput: string,
  options: ClientConfig & { builder?: string } = {},
  existingClient?: RestClient,
): Promise<BuilderListReport> {
  const address = assertAddress(addressInput, 'wallet address');
  const { client, network } = existingClient
    ? { client: existingClient, network: (options.testnet ? 'testnet' : 'mainnet') as Network }
    : createHyperliquidClient(options);

  const builderList = await client.getApprovedBuilders({ user: address }).catch(() => []);
  const approvedBuilders: BuilderFeeSummary[] = await Promise.all(
    (Array.isArray(builderList) ? builderList : []).map(async (b) => {
      const fee = await client.getMaxBuilderFee({ user: address, builder: b }).catch(() => 0);
      return formatBuilderFee(b, fee);
    }),
  );

  let queriedBuilder: BuilderFeeSummary | null = null;
  if (options.builder) {
    const builderAddr = assertAddress(options.builder, 'builder address');
    const fee = await client.getMaxBuilderFee({ user: address, builder: builderAddr }).catch(() => 0);
    queriedBuilder = formatBuilderFee(builderAddr, fee);
  }

  return {
    network,
    address,
    approvedBuilders,
    queriedBuilder,
  };
}

export async function checkPreTransfer(
  sourceInput: string,
  destinationInput: string,
  config: ClientConfig = {},
  existingClient?: RestClient,
): Promise<PreTransferCheckReport> {
  const source = assertAddress(sourceInput, 'source address');
  const destination = assertAddress(destinationInput, 'destination address');
  const { client, network } = existingClient
    ? { client: existingClient, network: (config.testnet ? 'testnet' : 'mainnet') as Network }
    : createHyperliquidClient(config);

  const raw = await client.getPreTransferCheck({ source, user: destination });
  return {
    network,
    source,
    destination,
    fee: String(raw.fee ?? '0'),
    isSanctioned: Boolean(raw.isSanctioned),
    userExists: Boolean(raw.userExists),
    userHasSentTx: Boolean(raw.userHasSentTx),
  };
}

export async function inspectAccount(
  addressInput: string,
  options: ClientConfig & { builder?: string } = {},
): Promise<AccountInspectReport> {
  const address = assertAddress(addressInput, 'wallet address');
  const { client, network } = createHyperliquidClient(options);

  const [
    roleRaw,
    rateLimit,
    agentReport,
    subReport,
    builderReport,
    perpSummary,
    spotState,
    abstraction,
    referral,
  ] = await Promise.all([
    client.getUserRole({ user: address }),
    getRateLimitBudget(address, options, client),
    listAgentWallets(address, options, client),
    listSubaccounts(address, options, client),
    listApprovedBuilders(address, options, client),
    client.getPerpAccountSummary({ user: address }).catch(() => null),
    client.getSpotBalances({ user: address }).catch(() => null),
    client.getUserAbstraction({ user: address }).catch(() => null),
    client.getReferralInfo({ user: address }).catch(() => null),
  ]);

  const { role, parent } = extractParentAddress(roleRaw);
  const openPositionsCount = (perpSummary?.assetPositions ?? []).filter(
    (p) => Math.abs(toNumber(p.position?.szi)) > 0,
  ).length;
  const spotTokensCount = (spotState?.balances ?? []).filter((b) => toNumber(b.total) > 0).length;

  return {
    network,
    address,
    role,
    parentAddress: parent,
    abstraction: typeof abstraction === 'string' ? abstraction : null,
    perpAccountValueUsd: toNumber(perpSummary?.marginSummary?.accountValue),
    withdrawableUsd: toNumber(perpSummary?.withdrawable),
    openPositionsCount,
    spotTokensCount,
    rateLimit,
    agents: agentReport.agents,
    agentSlots: agentReport.slots,
    subaccountsCount: subReport.subaccounts.length,
    subaccountsTotalPerpValueUsd: subReport.subaccountsTotalPerpValueUsd,
    approvedBuilders: builderReport.approvedBuilders,
    referralCumulativeVolumeUsd: referral ? toNumber(referral.cumVlm) : null,
    builderRewardsUsd: referral ? toNumber(referral.builderRewards) : null,
  };
}

export async function approveAgentWallet(
  params: {
    agentAddress: string;
    name?: string;
    validDays?: number;
    live?: boolean;
  },
  config: ClientConfig = {},
): Promise<ActionPreviewResult<{ agentAddress: string; agentName?: string; validUntilMs: number | null }>> {
  const agentAddress = assertAddress(params.agentAddress, 'agent address');
  const { agentName, validUntilMs } = buildAgentNameWithExpiry(params.name, params.validDays);
  const { client, network } = createHyperliquidClient(config);

  const warnings: string[] = [];
  const masterAddress = config.walletAddress ?? process.env.HL_WALLET_ADDRESS;
  if (masterAddress && /^0x[a-fA-F0-9]{40}$/.test(masterAddress)) {
    const existing = await listAgentWallets(masterAddress, config, client).catch(() => null);
    if (existing) {
      if (agentName && !existing.slots.canAddNamed) {
        warnings.push('Account already uses 3/3 named API wallet slots; approving a new named agent may replace or fail.');
      }
      if (!agentName && !existing.slots.canAddUnnamed) {
        warnings.push('Account already uses 1/1 unnamed API wallet slot; approving an unnamed agent will replace the existing one.');
      }
    }
  }

  const requestPayload = {
    agentAddress,
    ...(agentName ? { agentName } : {}),
  };

  if (!params.live) {
    return {
      mode: 'dry-run',
      network,
      action: 'approveApiWallet',
      params: { ...requestPayload, validUntilMs },
      warnings,
    };
  }

  if (!config.privateKey && !process.env.HL_PRIVATE_KEY) {
    throw new Error('Live mode requires HL_PRIVATE_KEY (master wallet private key) to sign approveApiWallet.');
  }

  const response = await client.approveApiWallet(requestPayload);
  return {
    mode: 'live',
    network,
    action: 'approveApiWallet',
    params: { ...requestPayload, validUntilMs },
    warnings,
    response,
  };
}

export async function createSubaccount(
  params: { name: string; live?: boolean },
  config: ClientConfig = {},
): Promise<ActionPreviewResult<{ name: string }>> {
  const name = params.name.trim();
  if (!name || name.length > 64) {
    throw new Error('Subaccount name must be between 1 and 64 characters.');
  }
  const { client, network } = createHyperliquidClient(config);
  const warnings: string[] = [];

  if (!params.live) {
    return {
      mode: 'dry-run',
      network,
      action: 'createSubAccount',
      params: { name },
      warnings,
    };
  }

  if (!config.privateKey && !process.env.HL_PRIVATE_KEY) {
    throw new Error('Live mode requires HL_PRIVATE_KEY to sign createSubAccount.');
  }

  const response = await client.createSubAccount({ name });
  return {
    mode: 'live',
    network,
    action: 'createSubAccount',
    params: { name },
    warnings,
    response,
  };
}

export async function renameSubaccount(
  params: { subAccountUser: string; name: string; live?: boolean },
  config: ClientConfig = {},
): Promise<ActionPreviewResult<{ subAccountUser: string; name: string }>> {
  const subAccountUser = assertAddress(params.subAccountUser, 'subaccount address');
  const name = params.name.trim();
  if (!name || name.length > 64) {
    throw new Error('Subaccount name must be between 1 and 64 characters.');
  }
  const { client, network } = createHyperliquidClient(config);

  if (!params.live) {
    return {
      mode: 'dry-run',
      network,
      action: 'renameSubAccount',
      params: { subAccountUser, name },
      warnings: [],
    };
  }

  if (!config.privateKey && !process.env.HL_PRIVATE_KEY) {
    throw new Error('Live mode requires HL_PRIVATE_KEY to sign renameSubAccount.');
  }

  const response = await client.renameSubAccount({ subAccountUser, name });
  return {
    mode: 'live',
    network,
    action: 'renameSubAccount',
    params: { subAccountUser, name },
    warnings: [],
    response,
  };
}

export async function transferSubaccountFunds(
  params: {
    subAccountUser: string;
    amount: number;
    direction: 'deposit' | 'withdraw';
    spotToken?: string;
    live?: boolean;
  },
  config: ClientConfig = {},
): Promise<ActionPreviewResult<{ subAccountUser: string; isDeposit: boolean; amount: number; spotToken?: string }>> {
  const subAccountUser = assertAddress(params.subAccountUser, 'subaccount address');
  if (!Number.isFinite(params.amount) || params.amount <= 0) {
    throw new Error(`Transfer amount must be a positive number, received ${params.amount}.`);
  }
  const isDeposit = params.direction === 'deposit';
  const { client, network } = createHyperliquidClient(config);
  const warnings: string[] = [];

  if (!params.spotToken) {
    const targetAddr = isDeposit ? (config.walletAddress ?? process.env.HL_WALLET_ADDRESS) : subAccountUser;
    if (targetAddr && /^0x[a-fA-F0-9]{40}$/.test(targetAddr)) {
      const summary = await client.getPerpAccountSummary({ user: targetAddr }).catch(() => null);
      if (summary) {
        const withdrawable = toNumber(summary.withdrawable);
        if (params.amount > withdrawable) {
          warnings.push(
            `Requested transfer ($${params.amount.toFixed(2)}) exceeds current withdrawable margin ($${withdrawable.toFixed(2)}) on ${targetAddr.toLowerCase()}.`,
          );
        }
      }
    }
  }

  const action = params.spotToken ? 'transferSpotToOrFromSubAccount' : 'transferUsdToOrFromSubAccount';
  const payload = {
    subAccountUser,
    isDeposit,
    amount: params.amount,
    ...(params.spotToken ? { spotToken: params.spotToken } : {}),
  };

  if (!params.live) {
    return {
      mode: 'dry-run',
      network,
      action,
      params: payload,
      warnings,
    };
  }

  if (!config.privateKey && !process.env.HL_PRIVATE_KEY) {
    throw new Error(`Live mode requires HL_PRIVATE_KEY to sign ${action}.`);
  }

  const response = params.spotToken
    ? await client.transferSpotToOrFromSubAccount({
        subAccountUser,
        isDeposit,
        token: params.spotToken,
        amount: String(params.amount),
      })
    : await client.transferUsdToOrFromSubAccount({
        subAccountUser,
        isDeposit,
        usd: params.amount,
      });

  return {
    mode: 'live',
    network,
    action,
    params: payload,
    warnings,
    response,
  };
}
