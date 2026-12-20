# hyperliquid-api-wallet-cli

TypeScript CLI and library for inspecting and managing Hyperliquid API/agent wallets, subaccounts, builder fee approvals, and API rate-limit budgets. Powered by [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api), the leading community maintained open-source SDK for Hyperliquid.

![hyperliquid-api-wallet-cli live terminal demo](https://raw.githubusercontent.com/harbourlark/hyperliquid-api-wallet-cli/main/assets/demo.gif)

## What this tool covers

Hyperliquid separates master signing keys from trading API wallets (agent wallets), organises multi-strategy balances into subaccounts, enforces volume-based API request caps, and tracks per-wallet builder fee approvals on chain. `hl-wallet` gives trading engineers and bot operators a single CLI and TypeScript library for those account operations:

- **Account audit (`inspect`)**: check wallet role (`user`, `agent`, `subAccount`, or `vault`), abstraction mode, perp equity, API rate-limit budget, registered API wallets, subaccounts, and approved builder codes in one call without an API key.
- **API / agent wallets (`agents`, `approve-agent`)**: list registered agents with `valid_until` expiry countdowns and slot usage (3 named + 1 unnamed), or preview and broadcast `approveApiWallet` with a 1 to 180 day validity window.
- **Subaccounts (`subaccounts`, `create-subaccount`, `rename-subaccount`, `transfer`)**: inspect master and subaccount perp equity, open positions, and spot balances (including `--all-dexs` HIP-3 coverage), create or rename subaccounts, and move USDC or spot tokens between master and subaccount.
- **Builder codes (`builders`)**: list every approved builder address on a wallet along with its max approved fee in tenths of a basis point, basis points, and percentage.
- **API rate limits and pre-transfer checks (`ratelimit`, `transfer-check`)**: measure remaining API request headroom against cumulative volume, and verify transfer fees and account activation before moving funds.

All write commands run in **dry-run mode by default** and require an explicit `--live` flag plus `HL_PRIVATE_KEY` before signing or broadcasting.

## Quick start

```bash
git clone https://github.com/harbourlark/hyperliquid-api-wallet-cli.git
cd hyperliquid-api-wallet-cli
npm install
npm run build
```

Run read-only audits against Hyperliquid mainnet or testnet with zero credentials:

```bash
# Full account audit (role, rate limit, API wallets, subaccounts, builder codes)
node dist/cli.js inspect 0x98769d0df2e6889951fcb9ebbc13c213c4e72507

# List registered API/agent wallets and slot usage
node dist/cli.js agents 0x2449922cb820e0cf5b51daf84341019157431c74

# List subaccounts and combined perp equity
node dist/cli.js subaccounts 0x76deb8e3504efec99c49b7ee7b8e5de5cffb70a3

# Check approved builder codes and max approved fees
node dist/cli.js builders 0x98769d0df2e6889951fcb9ebbc13c213c4e72507

# Inspect API request cap and remaining headroom
node dist/cli.js ratelimit 0x2449922cb820e0cf5b51daf84341019157431c74

# Run against Hyperliquid testnet with JSON output
node dist/cli.js inspect 0x2449922cb820e0cf5b51daf84341019157431c74 --testnet --json
```

## Example output

```text
Hyperliquid Account Audit (mainnet)
Address:     0x98769d0df2e6889951fcb9ebbc13c213c4e72507
Role:        user
Abstraction: default
Perp Equity: $15.36  |  Withdrawable: $0.00  |  Positions: 1  |  Spot Tokens: 0

Rate Limit:  314 / 221,393 used (0.14%)  |  Remaining: 221,079  |  Cum Volume: $211,393.61
API Wallets: 1 total  (named 1/3, unnamed 0/1)
Subaccounts: 0  (combined subaccount perp equity: $0.00)
Builders:    1 approved

Agent Address      Name     Status  Days Left  Valid Until (UTC)
-----------------  -------  ------  ---------  ------------------------
0xb58cfa...45eb96  agent_1  active  71.6       2027-03-02T06:21:51.638Z

Approved Builder                            Max Fee (bps)  Max Fee (%)  Tenths of bps
------------------------------------------  -------------  -----------  -------------
0x557edb253b1d7ed5f15b248a5a3fd919fa5d3c81  10.0           0.100%       100
```

## Write commands (dry-run by default)

Preview any write operation before signing:

```bash
# Preview approving a named API wallet valid for 90 days on testnet
node dist/cli.js approve-agent \
  --agent 0x1111111111111111111111111111111111111111 \
  --name mm-bot \
  --valid-days 90 \
  --testnet

# Preview creating a subaccount
node dist/cli.js create-subaccount --name arb-desk --testnet

# Preview renaming a subaccount
node dist/cli.js rename-subaccount \
  --subaccount 0x76deb8e3504efec99c49b7ee7b8e5de5cffb70a3 \
  --name arb-desk-v2 \
  --testnet

# Preview depositing 250 USDC into a subaccount
node dist/cli.js transfer \
  --subaccount 0x76deb8e3504efec99c49b7ee7b8e5de5cffb70a3 \
  --amount 250 \
  --direction deposit \
  --testnet
```

To broadcast a write command on mainnet or testnet, export `HL_PRIVATE_KEY` (the master wallet key) and pass `--live`:

```bash
export HL_PRIVATE_KEY="0x..."
export HL_WALLET_ADDRESS="0x..." # optional, enables pre-flight slot and balance checks
node dist/cli.js approve-agent --agent 0x... --name mm-bot --valid-days 90 --testnet --live
```

## TypeScript library usage

Every CLI command is exported as a typed async function from `hyperliquid-api-wallet-cli`:

```ts
import {
  inspectAccount,
  listAgentWallets,
  listSubaccounts,
  listApprovedBuilders,
  getRateLimitBudget,
  approveAgentWallet,
} from 'hyperliquid-api-wallet-cli';

const audit = await inspectAccount('0x98769d0df2e6889951fcb9ebbc13c213c4e72507');
console.log(audit.rateLimit.requestsRemaining, audit.approvedBuilders);

const preview = await approveAgentWallet(
  { agentAddress: '0x1111111111111111111111111111111111111111', name: 'grid-bot', validDays: 60 },
  { testnet: true },
);
console.log(preview);
```

## Command reference

| Command | Mode | SDK methods used |
| --- | --- | --- |
| `inspect <address>` | Read-only | `getUserRole`, `getUserRateLimit`, `getExtraAgents`, `getSubAccounts`, `getApprovedBuilders`, `getMaxBuilderFee`, `getPerpAccountSummary`, `getSpotBalances`, `getUserAbstraction`, `getReferralInfo` |
| `agents <address>` | Read-only | `getUserRole`, `getExtraAgents` |
| `subaccounts <address> [--all-dexs]` | Read-only | `getUserRole`, `getPerpAccountSummary`, `getSubAccounts`, `getSubAccountsWithAllDexStates` |
| `builders <address> [--builder <0x...>]` | Read-only | `getApprovedBuilders`, `getMaxBuilderFee` |
| `ratelimit <address>` | Read-only | `getUserRateLimit` |
| `transfer-check --source <0x...> --destination <0x...>` | Read-only | `getPreTransferCheck` |
| `approve-agent --agent <0x...> [--name <label>] [--valid-days <1..180>]` | Dry-run / `--live` | `approveApiWallet` |
| `create-subaccount --name <label>` | Dry-run / `--live` | `createSubAccount` |
| `rename-subaccount --subaccount <0x...> --name <label>` | Dry-run / `--live` | `renameSubAccount` |
| `transfer --subaccount <0x...> --amount <num> --direction <deposit\|withdraw>` | Dry-run / `--live` | `transferUsdToOrFromSubAccount`, `transferSpotToOrFromSubAccount` |

## Frequently raised questions

**Does reading API wallets, subaccounts, or builder approvals require a private key?**
No. All inspection commands (`inspect`, `agents`, `subaccounts`, `builders`, `ratelimit`, and `transfer-check`) query public Hyperliquid info endpoints and work with any `0x` wallet address.

**How many API/agent wallets can one Hyperliquid master account register?**
One unnamed agent wallet plus up to three named agent wallets. Named agents can include a `valid_until <timestamp>` suffix up to 180 days ahead, which `hl-wallet approve-agent --valid-days` builds automatically.

**Can an API/agent wallet approve another API wallet or transfer funds?**
No. API/agent wallets sign trading actions only. Approving new agents, creating subaccounts, and transferring funds between master and subaccount require signing with the master wallet key.

## Documentation and SDK

- [Hyperliquid TypeScript SDK Documentation](https://docs.siebly.com/hyperliquid/)
- [`@siebly/hyperliquid-api` on npm](https://www.npmjs.com/package/@siebly/hyperliquid-api)
- [Siebly SDKs](https://siebly.com/)

## Licence

MIT
