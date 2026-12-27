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
- **Multi-account API wallet audit (`audit`)**: check agent wallet expiry countdowns, rate-limit headroom, and account readiness across one or many addresses, export the results as CSV, JSON, or JSONL, and exit with code 2 from cron or CI when `--fail-on-warn` finds an expiring API wallet or a rate-limit budget near its cap.

All write commands run in **dry-run mode by default** and require an explicit `--live` flag plus `HL_PRIVATE_KEY` before signing or broadcasting.

## Quick start

From npm, with Node.js 20 or newer:

```bash
# Run without installing
npx --yes hyperliquid-api-wallet-cli --help

# Or install globally, which adds the hl-wallet command
npm install -g hyperliquid-api-wallet-cli
hl-wallet --help
```

Or from a clone of this repository:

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

## API wallet audit for multiple accounts

The `audit` command is read-only and never loads `HL_PRIVATE_KEY`, even when it is set in the environment. It reads each account's role with `getUserRole`, its registered API wallets with `getExtraAgents`, its request budget with `getUserRateLimit`, and its perp equity with `getPerpAccountSummary`. When the supplied address is itself an API wallet or a subaccount, the audit follows the role to the master account and audits that account.

Each API wallet receives one of four statuses:

| Status | Meaning |
| --- | --- |
| `OK` | The API wallet expires later than the warning window. |
| `EXPIRING_SOON` | The API wallet expires within `--warn-days` days (default 14). |
| `EXPIRED` | The `valid_until` timestamp is in the past. |
| `NONE` | The API wallet has no expiry, or the account has no API wallets. |

The rate-limit status is `NEAR_CAP` when requests used reach `--warn-usage` percent of the allowance (cap plus surplus, default 80), otherwise `OK`. The readiness column summarises each account as `READY`, `ATTENTION`, `NO_AGENTS`, or `NOT_FOUND`.

```bash
# Audit three accounts with a 30 day expiry warning window
node dist/cli.js audit --addresses 0x2449922cb820e0cf5b51daf84341019157431c74,0x98769d0df2e6889951fcb9ebbc13c213c4e72507,0x76deb8e3504efec99c49b7ee7b8e5de5cffb70a3 --warn-days 30

# Audit an API wallet address; the audit follows it to its master account
node dist/cli.js audit 0xb58cfaf0054b28905a9979666d1eb5e18d45eb96

# Export one row per API wallet to CSV (format inferred from the file extension)
node dist/cli.js audit --addresses 0x2449922cb820e0cf5b51daf84341019157431c74,0x98769d0df2e6889951fcb9ebbc13c213c4e72507 --out agent-audit.csv

# Export one JSON object per account, and warn when usage passes 70% of the allowance
node dist/cli.js audit --addresses 0x2449922cb820e0cf5b51daf84341019157431c74,0x98769d0df2e6889951fcb9ebbc13c213c4e72507 --format jsonl --out agent-audit.jsonl --warn-usage 70

# Exit with code 2 when any API wallet is expiring or any budget is near its cap
node dist/cli.js audit --addresses 0x2449922cb820e0cf5b51daf84341019157431c74,0x98769d0df2e6889951fcb9ebbc13c213c4e72507 --warn-days 30 --fail-on-warn
```

### Example output

```text
Hyperliquid API Wallet Audit (mainnet)
Generated: 2026-12-22T10:06:37.044Z  |  Warn window: 30 days  |  Rate-limit warning threshold: 80%

Account                                     Role  Readiness  Agents  Agent Status   Next Expiry (days)  Used / Allowance     Used %  Quota Left %  Rate Limit
------------------------------------------  ----  ---------  ------  -------------  ------------------  -------------------  ------  ------------  ----------
0x2449922cb820e0cf5b51daf84341019157431c74  user  ATTENTION  3       EXPIRING_SOON  21.9                28,638 / 21,228,554  0.13%   99.87%        OK        
0x98769d0df2e6889951fcb9ebbc13c213c4e72507  user  READY      1       OK             69.8                338 / 229,647        0.15%   99.85%        OK        
0x76deb8e3504efec99c49b7ee7b8e5de5cffb70a3  user  NO_AGENTS  0       NONE           -                   2,989 / 16,715,084   0.02%   99.98%        OK        

Master Account     Agent Address                               Name     Status         Days Left  Valid Until (UTC)       
-----------------  ------------------------------------------  -------  -------------  ---------  ------------------------
0x244992...431c74  0xbc56fac79d6d28f5b8486ca93150359dbec375ac  trading  EXPIRING_SOON  21.9       2027-01-13T08:54:16.401Z
0x244992...431c74  0x479c0fea52310132ac13910d87fd2194912bf756  mobile   EXPIRING_SOON  22         2027-01-13T10:18:34.077Z
0x244992...431c74  0xdf2d31ceeb75092360fb66827d189668b1c4e718  backup   EXPIRING_SOON  26.2       2027-01-17T14:33:27.090Z
0x98769d...e72507  0xb58cfaf0054b28905a9979666d1eb5e18d45eb96  agent_1  OK             69.8       2027-03-02T06:21:51.638Z

Summary: 3 account(s), 4 API wallet(s)  |  OK 1  |  EXPIRING_SOON 3  |  EXPIRED 0  |  NONE 0  |  Near cap 0  |  Accounts with warnings 1
Warning [0x244992...431c74]: API wallet trading (0xbc56fac79d6d28f5b8486ca93150359dbec375ac) expires in 21.9 days (2027-01-13T08:54:16.401Z).
Warning [0x244992...431c74]: API wallet mobile (0x479c0fea52310132ac13910d87fd2194912bf756) expires in 22 days (2027-01-13T10:18:34.077Z).
Warning [0x244992...431c74]: API wallet backup (0xdf2d31ceeb75092360fb66827d189668b1c4e718) expires in 26.2 days (2027-01-17T14:33:27.090Z).
```

Auditing an API wallet address follows the `agent` role to its master account:

```text
Hyperliquid API Wallet Audit (mainnet)
Generated: 2026-12-22T10:06:44.044Z  |  Warn window: 14 days  |  Rate-limit warning threshold: 80%

Account                                     Role                        Readiness  Agents  Agent Status  Next Expiry (days)  Used / Allowance  Used %  Quota Left %  Rate Limit
------------------------------------------  --------------------------  ---------  ------  ------------  ------------------  ----------------  ------  ------------  ----------
0xb58cfaf0054b28905a9979666d1eb5e18d45eb96  agent -> 0x98769d...e72507  READY      1       OK            69.8                338 / 229,647     0.15%   99.85%        OK        

Master Account     Agent Address                               Name     Status  Days Left  Valid Until (UTC)       
-----------------  ------------------------------------------  -------  ------  ---------  ------------------------
0x98769d...e72507  0xb58cfaf0054b28905a9979666d1eb5e18d45eb96  agent_1  OK      69.8       2027-03-02T06:21:51.638Z

Summary: 1 account(s), 1 API wallet(s)  |  OK 1  |  EXPIRING_SOON 0  |  EXPIRED 0  |  NONE 0  |  Near cap 0  |  Accounts with warnings 0
```

CSV export (`agent-audit.csv`), one row per API wallet:

```csv
account,audit_account,role,readiness,agent_status,agent_address,agent_name,agent_audit_status,days_remaining,valid_until_utc,cumulative_volume_usd,requests_used,requests_cap,requests_surplus,requests_remaining,utilisation_pct,remaining_quota_pct,rate_limit_status,warnings
0x2449922cb820e0cf5b51daf84341019157431c74,0x2449922cb820e0cf5b51daf84341019157431c74,user,ATTENTION,EXPIRING_SOON,0xbc56fac79d6d28f5b8486ca93150359dbec375ac,trading,EXPIRING_SOON,21.9,2027-01-13T08:54:16.401Z,21218554.78,28638,21228554,0,21199916,0.13,99.87,OK,API wallet trading (0xbc56fac79d6d28f5b8486ca93150359dbec375ac) expires in 21.9 days (2027-01-13T08:54:16.401Z). | API wallet mobile (0x479c0fea52310132ac13910d87fd2194912bf756) expires in 22 days (2027-01-13T10:18:34.077Z). | API wallet backup (0xdf2d31ceeb75092360fb66827d189668b1c4e718) expires in 26.2 days (2027-01-17T14:33:27.090Z).
0x2449922cb820e0cf5b51daf84341019157431c74,0x2449922cb820e0cf5b51daf84341019157431c74,user,ATTENTION,EXPIRING_SOON,0x479c0fea52310132ac13910d87fd2194912bf756,mobile,EXPIRING_SOON,22,2027-01-13T10:18:34.077Z,21218554.78,28638,21228554,0,21199916,0.13,99.87,OK,API wallet trading (0xbc56fac79d6d28f5b8486ca93150359dbec375ac) expires in 21.9 days (2027-01-13T08:54:16.401Z). | API wallet mobile (0x479c0fea52310132ac13910d87fd2194912bf756) expires in 22 days (2027-01-13T10:18:34.077Z). | API wallet backup (0xdf2d31ceeb75092360fb66827d189668b1c4e718) expires in 26.2 days (2027-01-17T14:33:27.090Z).
0x2449922cb820e0cf5b51daf84341019157431c74,0x2449922cb820e0cf5b51daf84341019157431c74,user,ATTENTION,EXPIRING_SOON,0xdf2d31ceeb75092360fb66827d189668b1c4e718,backup,EXPIRING_SOON,26.2,2027-01-17T14:33:27.090Z,21218554.78,28638,21228554,0,21199916,0.13,99.87,OK,API wallet trading (0xbc56fac79d6d28f5b8486ca93150359dbec375ac) expires in 21.9 days (2027-01-13T08:54:16.401Z). | API wallet mobile (0x479c0fea52310132ac13910d87fd2194912bf756) expires in 22 days (2027-01-13T10:18:34.077Z). | API wallet backup (0xdf2d31ceeb75092360fb66827d189668b1c4e718) expires in 26.2 days (2027-01-17T14:33:27.090Z).
0x98769d0df2e6889951fcb9ebbc13c213c4e72507,0x98769d0df2e6889951fcb9ebbc13c213c4e72507,user,READY,OK,0xb58cfaf0054b28905a9979666d1eb5e18d45eb96,agent_1,OK,69.8,2027-03-02T06:21:51.638Z,219647.42,338,229647,0,229309,0.15,99.85,OK,
0x76deb8e3504efec99c49b7ee7b8e5de5cffb70a3,0x76deb8e3504efec99c49b7ee7b8e5de5cffb70a3,user,NO_AGENTS,NONE,,,,,,16705084.57,2989,16715084,0,16712095,0.02,99.98,OK,
```

With `--fail-on-warn`, the 30 day audit above exits with code 2 because three API wallets on `0x2449922c...431c74` expire within the warning window.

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
  auditAccounts,
} from 'hyperliquid-api-wallet-cli';

const audit = await inspectAccount('0x98769d0df2e6889951fcb9ebbc13c213c4e72507');
console.log(audit.rateLimit.requestsRemaining, audit.approvedBuilders);

const preview = await approveAgentWallet(
  { agentAddress: '0x1111111111111111111111111111111111111111', name: 'grid-bot', validDays: 60 },
  { testnet: true },
);
console.log(preview);

const agentAudit = await auditAccounts(
  ['0x2449922cb820e0cf5b51daf84341019157431c74', '0x98769d0df2e6889951fcb9ebbc13c213c4e72507'],
  { warnDays: 30, warnUsagePct: 80 },
);
console.log(agentAudit.summary, agentAudit.hasWarnings);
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
| `audit [address] [--addresses <0x...,0x...>] [--warn-days <n>] [--warn-usage <pct>] [--format <csv\|json\|jsonl>] [--out <file>] [--fail-on-warn]` | Read-only | `getUserRole`, `getExtraAgents`, `getUserRateLimit`, `getPerpAccountSummary` |
| `approve-agent --agent <0x...> [--name <label>] [--valid-days <1..180>]` | Dry-run / `--live` | `approveApiWallet` |
| `create-subaccount --name <label>` | Dry-run / `--live` | `createSubAccount` |
| `rename-subaccount --subaccount <0x...> --name <label>` | Dry-run / `--live` | `renameSubAccount` |
| `transfer --subaccount <0x...> --amount <num> --direction <deposit\|withdraw>` | Dry-run / `--live` | `transferUsdToOrFromSubAccount`, `transferSpotToOrFromSubAccount` |

## Frequently raised questions

**Does reading API wallets, subaccounts, or builder approvals require a private key?**
No. All inspection commands (`inspect`, `agents`, `subaccounts`, `builders`, `ratelimit`, `transfer-check`, and `audit`) query public Hyperliquid info endpoints and work with any `0x` wallet address.

**How many API/agent wallets can one Hyperliquid master account register?**
One unnamed agent wallet plus up to three named agent wallets. Named agents can include a `valid_until <timestamp>` suffix up to 180 days ahead, which `hl-wallet approve-agent --valid-days` builds automatically.

**Can an API/agent wallet approve another API wallet or transfer funds?**
No. API/agent wallets sign trading actions only. Approving new agents, creating subaccounts, and transferring funds between master and subaccount require signing with the master wallet key.

**How can a cron job or CI pipeline detect API wallets that are about to expire?**
Run `hl-wallet audit --addresses <0x...,0x...> --warn-days 14 --fail-on-warn`. The command exits with code 2 when any API wallet is expired or expiring within the warning window, or when any account has used at least `--warn-usage` percent of its API request allowance. Add `--out agent-audit.csv` to keep a record of each run.

## Documentation and SDK

- [Hyperliquid TypeScript SDK Documentation](https://docs.siebly.com/hyperliquid/)
- [`@siebly/hyperliquid-api` on npm](https://www.npmjs.com/package/@siebly/hyperliquid-api)
- [Siebly SDKs](https://siebly.com/)

## Licence

MIT
