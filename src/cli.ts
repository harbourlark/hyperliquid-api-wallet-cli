#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  formatInt,
  formatPct,
  formatUsd,
  renderTable,
  shortenAddress,
} from './format.js';
import {
  approveAgentWallet,
  checkPreTransfer,
  createSubaccount,
  getRateLimitBudget,
  inspectAccount,
  listAgentWallets,
  listApprovedBuilders,
  listSubaccounts,
  renameSubaccount,
  transferSubaccountFunds,
} from './wallet-ops.js';
import {
  auditAccounts,
  auditExitCode,
  parseAddressList,
  resolveExportFormat,
  serialiseAudit,
  writeAuditExport,
} from './audit.js';

export interface ParsedArgs {
  command: string;
  positionals: string[];
  flags: Record<string, string | boolean>;
}

export function parseArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      if (eq !== -1) {
        flags[token.slice(2, eq)] = token.slice(eq + 1);
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (next && !next.startsWith('--')) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else if (token === '-h') {
      flags.help = true;
    } else {
      positionals.push(token);
    }
  }

  const command = positionals.shift() ?? 'help';
  return { command, positionals, flags };
}

function flagString(flags: Record<string, string | boolean>, key: string): string | undefined {
  const v = flags[key];
  return typeof v === 'string' ? v : undefined;
}

function flagBool(flags: Record<string, string | boolean>, key: string): boolean {
  return flags[key] === true || flags[key] === 'true';
}

function flagNumber(flags: Record<string, string | boolean>, key: string): number | undefined {
  const s = flagString(flags, key);
  if (s === undefined) return undefined;
  const n = Number(s);
  if (!Number.isFinite(n)) {
    throw new Error(`Invalid numeric value for --${key}: "${s}"`);
  }
  return n;
}

const HELP_TEXT = `hl-wallet: Hyperliquid API/agent wallets, subaccounts, builder approvals, and rate-limit CLI

Usage:
  hl-wallet <command> [arguments] [options]

Read-only commands (no private key required):
  inspect <address>                       Full audit: role, rate limits, API wallets, subaccounts, builders
  agents <address>                        List registered API/agent wallets, expiry countdowns, and slot usage
  subaccounts <address> [--all-dexs]      List subaccounts with perp equity, open positions, and spot balances
  builders <address> [--builder <0x...>]  List approved builder codes and max approved fees (bps and %)
  ratelimit <address>                     Show API request cap, usage, surplus, and remaining headroom
  transfer-check --source <0x...> --destination <0x...>
                                          Run pre-transfer fee and account activation checks
  audit [address] [--addresses 0x...,0x...] [--warn-days <n>] [--warn-usage <pct>]
        [--format csv|json|jsonl] [--out <file>] [--fail-on-warn]
                                          Read-only agent wallet expiry and rate-limit headroom audit
                                          for one or more accounts (exit code 2 with --fail-on-warn)

Write commands (dry-run by default; pass --live with HL_PRIVATE_KEY to broadcast):
  approve-agent --agent <0x...> [--name <label>] [--valid-days <1..180>] [--live]
  create-subaccount --name <label> [--live]
  rename-subaccount --subaccount <0x...> --name <label> [--live]
  transfer --subaccount <0x...> --amount <num> --direction <deposit|withdraw> [--spot-token <token>] [--live]

Global options:
  --testnet                               Use Hyperliquid testnet instead of mainnet
  --json                                  Emit machine-readable JSON
  --help, -h                              Show this help message
`;

function printJson(data: unknown): void {
  console.log(JSON.stringify(data, null, 2));
}

async function main(): Promise<void> {
  const { command, positionals, flags } = parseArgs(process.argv.slice(2));
  if (flagBool(flags, 'help') || command === 'help') {
    console.log(HELP_TEXT);
    return;
  }

  const testnet = flagBool(flags, 'testnet');
  const json = flagBool(flags, 'json');
  const live = flagBool(flags, 'live');
  const config = { testnet };

  switch (command) {
    case 'inspect': {
      const address = positionals[0] ?? flagString(flags, 'address') ?? process.env.HL_WALLET_ADDRESS;
      if (!address) throw new Error('Missing wallet address. Usage: hl-wallet inspect <0x...>');
      const report = await inspectAccount(address, { ...config, builder: flagString(flags, 'builder') });
      if (json) return printJson(report);

      console.log(`Hyperliquid Account Audit (${report.network})`);
      console.log(`Address:     ${report.address}`);
      console.log(`Role:        ${report.role}${report.parentAddress ? ` (parent: ${report.parentAddress})` : ''}`);
      if (report.abstraction) console.log(`Abstraction: ${report.abstraction}`);
      console.log(`Perp Equity: ${formatUsd(report.perpAccountValueUsd)}  |  Withdrawable: ${formatUsd(report.withdrawableUsd)}  |  Positions: ${report.openPositionsCount}  |  Spot Tokens: ${report.spotTokensCount}`);
      console.log('');
      console.log(
        `Rate Limit:  ${formatInt(report.rateLimit.requestsUsed)} / ${formatInt(report.rateLimit.requestsCap)} used (${formatPct(report.rateLimit.utilisationPercent)})  |  Remaining: ${formatInt(report.rateLimit.requestsRemaining)}  |  Cum Volume: ${formatUsd(report.rateLimit.cumulativeVolumeUsd)}`,
      );
      console.log(
        `API Wallets: ${report.agents.length} total  (named ${report.agentSlots.namedUsed}/${report.agentSlots.namedMax}, unnamed ${report.agentSlots.unnamedUsed}/${report.agentSlots.unnamedMax})`,
      );
      console.log(
        `Subaccounts: ${report.subaccountsCount}  (combined subaccount perp equity: ${formatUsd(report.subaccountsTotalPerpValueUsd)})`,
      );
      console.log(`Builders:    ${report.approvedBuilders.length} approved`);

      if (report.agents.length > 0) {
        console.log('');
        console.log(
          renderTable(
            ['Agent Address', 'Name', 'Status', 'Days Left', 'Valid Until (UTC)'],
            report.agents.map((a) => [
              shortenAddress(a.address),
              a.name,
              a.status,
              a.daysRemaining !== null ? String(a.daysRemaining) : '-',
              a.validUntilIso ?? 'none',
            ]),
          ),
        );
      }

      if (report.approvedBuilders.length > 0) {
        console.log('');
        console.log(
          renderTable(
            ['Approved Builder', 'Max Fee (bps)', 'Max Fee (%)', 'Tenths of bps'],
            report.approvedBuilders.map((b) => [
              b.builder,
              b.maxFeeBps.toFixed(1),
              formatPct(b.maxFeePercent, 3),
              String(b.maxFeeTenthsOfBps),
            ]),
          ),
        );
      }
      return;
    }

    case 'agents': {
      const address = positionals[0] ?? flagString(flags, 'address') ?? process.env.HL_WALLET_ADDRESS;
      if (!address) throw new Error('Missing wallet address. Usage: hl-wallet agents <0x...>');
      const report = await listAgentWallets(address, config);
      if (json) return printJson(report);

      console.log(`API / Agent Wallets (${report.network}) for ${report.address}`);
      console.log(`Role: ${report.role}${report.parentUser ? `  |  Master Account: ${report.parentUser}` : ''}`);
      console.log(`Slot Usage: named ${report.slots.namedUsed}/${report.slots.namedMax}, unnamed ${report.slots.unnamedUsed}/${report.slots.unnamedMax}`);
      console.log('');
      if (report.agents.length === 0) {
        console.log('No API/agent wallets registered for this address.');
        return;
      }
      console.log(
        renderTable(
          ['Agent Address', 'Name', 'Status', 'Days Left', 'Valid Until (UTC)'],
          report.agents.map((a) => [
            a.address,
            a.name,
            a.status,
            a.daysRemaining !== null ? String(a.daysRemaining) : '-',
            a.validUntilIso ?? 'none',
          ]),
        ),
      );
      return;
    }

    case 'subaccounts': {
      const address = positionals[0] ?? flagString(flags, 'address') ?? process.env.HL_WALLET_ADDRESS;
      if (!address) throw new Error('Missing wallet address. Usage: hl-wallet subaccounts <0x...>');
      const report = await listSubaccounts(address, { ...config, allDexs: flagBool(flags, 'all-dexs') });
      if (json) return printJson(report);

      console.log(`Subaccounts (${report.network}) for ${report.address}`);
      console.log(
        `Master Perp Equity: ${formatUsd(report.masterPerpAccountValueUsd)}  |  Subaccounts: ${formatUsd(report.subaccountsTotalPerpValueUsd)}  |  Combined: ${formatUsd(report.combinedPerpAccountValueUsd)}`,
      );
      console.log('');
      if (report.subaccounts.length === 0) {
        console.log('No subaccounts found for this address.');
        return;
      }
      console.log(
        renderTable(
          ['Subaccount', 'Name', 'Perp Equity', 'Withdrawable', 'Positions', 'Spot Assets'],
          report.subaccounts.map((s) => [
            shortenAddress(s.address),
            s.name,
            formatUsd(s.perpAccountValueUsd),
            formatUsd(s.withdrawableUsd),
            String(s.openPositionsCount),
            s.spotBalances.length > 0
              ? s.spotBalances.map((b) => `${b.coin}:${b.total.toFixed(2)}`).join(', ')
              : '-',
          ]),
        ),
      );
      return;
    }

    case 'builders': {
      const address = positionals[0] ?? flagString(flags, 'address') ?? process.env.HL_WALLET_ADDRESS;
      if (!address) throw new Error('Missing wallet address. Usage: hl-wallet builders <0x...>');
      const report = await listApprovedBuilders(address, { ...config, builder: flagString(flags, 'builder') });
      if (json) return printJson(report);

      console.log(`Approved Builder Codes (${report.network}) for ${report.address}`);
      if (report.approvedBuilders.length === 0) {
        console.log('No approved builder codes on this address.');
      } else {
        console.log('');
        console.log(
          renderTable(
            ['Builder Address', 'Max Fee (bps)', 'Max Fee (%)', 'Tenths of bps'],
            report.approvedBuilders.map((b) => [
              b.builder,
              b.maxFeeBps.toFixed(1),
              formatPct(b.maxFeePercent, 3),
              String(b.maxFeeTenthsOfBps),
            ]),
          ),
        );
      }
      if (report.queriedBuilder) {
        console.log('');
        console.log(
          `Queried Builder ${report.queriedBuilder.builder}: max fee ${report.queriedBuilder.maxFeeBps.toFixed(1)} bps (${formatPct(report.queriedBuilder.maxFeePercent, 3)})`,
        );
      }
      return;
    }

    case 'ratelimit': {
      const address = positionals[0] ?? flagString(flags, 'address') ?? process.env.HL_WALLET_ADDRESS;
      if (!address) throw new Error('Missing wallet address. Usage: hl-wallet ratelimit <0x...>');
      const report = await getRateLimitBudget(address, config);
      if (json) return printJson(report);

      console.log(`API Rate-Limit Budget (${report.network}) for ${report.address}`);
      console.log(
        renderTable(
          ['Metric', 'Value'],
          [
            ['Cumulative Volume', formatUsd(report.cumulativeVolumeUsd)],
            ['Requests Used', formatInt(report.requestsUsed)],
            ['Requests Cap', formatInt(report.requestsCap)],
            ['Requests Surplus', formatInt(report.requestsSurplus)],
            ['Remaining Headroom', formatInt(report.requestsRemaining)],
            ['Utilisation', formatPct(report.utilisationPercent)],
          ],
        ),
      );
      return;
    }

    case 'transfer-check': {
      const source = flagString(flags, 'source') ?? positionals[0];
      const destination = flagString(flags, 'destination') ?? positionals[1];
      if (!source || !destination) {
        throw new Error('Usage: hl-wallet transfer-check --source <0x...> --destination <0x...>');
      }
      const report = await checkPreTransfer(source, destination, config);
      if (json) return printJson(report);

      console.log(`Pre-Transfer Check (${report.network})`);
      console.log(
        renderTable(
          ['Field', 'Value'],
          [
            ['Source', report.source],
            ['Destination', report.destination],
            ['Estimated Fee (USDC)', report.fee],
            ['Destination Exists', String(report.userExists)],
            ['Destination Has Sent Tx', String(report.userHasSentTx)],
            ['Sanctioned', String(report.isSanctioned)],
          ],
        ),
      );
      return;
    }

    case 'audit': {
      const addresses = parseAddressList(
        ...positionals,
        flagString(flags, 'addresses'),
        positionals.length === 0 && !flagString(flags, 'addresses') ? process.env.HL_WALLET_ADDRESS : undefined,
      );
      if (addresses.length === 0) {
        throw new Error('Missing wallet address. Usage: hl-wallet audit <0x...> [--addresses 0x...,0x...]');
      }
      const report = await auditAccounts(addresses, {
        testnet,
        warnDays: flagNumber(flags, 'warn-days'),
        warnUsagePct: flagNumber(flags, 'warn-usage'),
      });

      const outPath = flagString(flags, 'out');
      const formatFlag = flagString(flags, 'format');
      if (outPath) {
        const format = resolveExportFormat(formatFlag, outPath);
        await writeAuditExport(report, outPath, format);
        console.error(`Wrote ${report.accounts.length} account audit(s) to ${outPath} (${format}).`);
      } else if (formatFlag && !json) {
        process.stdout.write(serialiseAudit(report, resolveExportFormat(formatFlag, undefined)));
      } else if (json) {
        printJson(report);
      } else {
        console.log(`Hyperliquid API Wallet Audit (${report.network})`);
        console.log(
          `Generated: ${report.generatedAtIso}  |  Warn window: ${report.warnDays} days  |  Rate-limit warning threshold: ${report.warnUsagePct}%`,
        );
        console.log('');
        console.log(
          renderTable(
            ['Account', 'Role', 'Readiness', 'Agents', 'Agent Status', 'Next Expiry (days)', 'Used / Allowance', 'Used %', 'Quota Left %', 'Rate Limit'],
            report.accounts.map((a) => [
              a.address,
              a.parentAddress ? `${a.role} -> ${shortenAddress(a.parentAddress)}` : a.role,
              a.readiness,
              String(a.agents.length),
              a.agentStatus,
              a.nextExpiryDays !== null ? String(a.nextExpiryDays) : '-',
              `${formatInt(a.requestsUsed)} / ${formatInt(a.totalAllowance)}`,
              formatPct(a.utilisationPercent),
              formatPct(a.remainingQuotaPercent),
              a.rateLimitStatus,
            ]),
          ),
        );

        const agentRows = report.accounts.flatMap((a) =>
          a.agents.map((g) => [
            shortenAddress(a.auditAddress),
            g.address,
            g.name,
            g.auditStatus,
            g.daysRemaining !== null ? String(g.daysRemaining) : '-',
            g.validUntilIso ?? 'none',
          ]),
        );
        if (agentRows.length > 0) {
          console.log('');
          console.log(
            renderTable(
              ['Master Account', 'Agent Address', 'Name', 'Status', 'Days Left', 'Valid Until (UTC)'],
              agentRows,
            ),
          );
        }

        const s = report.summary;
        console.log('');
        console.log(
          `Summary: ${s.accounts} account(s), ${s.agents} API wallet(s)  |  OK ${s.ok}  |  EXPIRING_SOON ${s.expiringSoon}  |  EXPIRED ${s.expired}  |  NONE ${s.noExpiry}  |  Near cap ${s.nearCap}  |  Accounts with warnings ${s.accountsWithWarnings}`,
        );
        for (const a of report.accounts) {
          for (const w of a.warnings) console.log(`Warning [${shortenAddress(a.address)}]: ${w}`);
        }
      }

      const code = auditExitCode(report, flagBool(flags, 'fail-on-warn'));
      if (code !== 0) {
        console.error(`Audit found ${report.summary.accountsWithWarnings} account(s) with warnings; exiting with code ${code}.`);
        process.exitCode = code;
      }
      return;
    }

    case 'approve-agent': {
      const agentAddress = flagString(flags, 'agent') ?? positionals[0];
      if (!agentAddress) {
        throw new Error('Usage: hl-wallet approve-agent --agent <0x...> [--name <label>] [--valid-days <1..180>] [--live]');
      }
      const result = await approveAgentWallet(
        {
          agentAddress,
          name: flagString(flags, 'name'),
          validDays: flagNumber(flags, 'valid-days'),
          live,
        },
        config,
      );
      if (json) return printJson(result);
      console.log(`[${result.mode.toUpperCase()}] ${result.action} (${result.network})`);
      console.log(JSON.stringify(result.params, null, 2));
      for (const w of result.warnings) console.log(`Warning: ${w}`);
      if (result.response) console.log('Response:', JSON.stringify(result.response));
      return;
    }

    case 'create-subaccount': {
      const name = flagString(flags, 'name') ?? positionals[0];
      if (!name) throw new Error('Usage: hl-wallet create-subaccount --name <label> [--live]');
      const result = await createSubaccount({ name, live }, config);
      if (json) return printJson(result);
      console.log(`[${result.mode.toUpperCase()}] ${result.action} (${result.network})`);
      console.log(JSON.stringify(result.params, null, 2));
      if (result.response) console.log('Response:', JSON.stringify(result.response));
      return;
    }

    case 'rename-subaccount': {
      const subAccountUser = flagString(flags, 'subaccount') ?? positionals[0];
      const name = flagString(flags, 'name') ?? positionals[1];
      if (!subAccountUser || !name) {
        throw new Error('Usage: hl-wallet rename-subaccount --subaccount <0x...> --name <label> [--live]');
      }
      const result = await renameSubaccount({ subAccountUser, name, live }, config);
      if (json) return printJson(result);
      console.log(`[${result.mode.toUpperCase()}] ${result.action} (${result.network})`);
      console.log(JSON.stringify(result.params, null, 2));
      if (result.response) console.log('Response:', JSON.stringify(result.response));
      return;
    }

    case 'transfer': {
      const subAccountUser = flagString(flags, 'subaccount');
      const amount = flagNumber(flags, 'amount');
      const direction = flagString(flags, 'direction');
      if (!subAccountUser || amount === undefined || (direction !== 'deposit' && direction !== 'withdraw')) {
        throw new Error(
          'Usage: hl-wallet transfer --subaccount <0x...> --amount <num> --direction <deposit|withdraw> [--spot-token <token>] [--live]',
        );
      }
      const result = await transferSubaccountFunds(
        {
          subAccountUser,
          amount,
          direction,
          spotToken: flagString(flags, 'spot-token'),
          live,
        },
        config,
      );
      if (json) return printJson(result);
      console.log(`[${result.mode.toUpperCase()}] ${result.action} (${result.network})`);
      console.log(JSON.stringify(result.params, null, 2));
      for (const w of result.warnings) console.log(`Warning: ${w}`);
      if (result.response) console.log('Response:', JSON.stringify(result.response));
      return;
    }

    default:
      throw new Error(`Unknown command "${command}". Run "hl-wallet --help" for usage.`);
  }
}

function isCliEntrypoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return entry.endsWith('cli.js') || entry.endsWith('cli.ts');
  }
}
if (isCliEntrypoint()) {
  main().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`Error: ${message}`);
    process.exitCode = 1;
  });
}
