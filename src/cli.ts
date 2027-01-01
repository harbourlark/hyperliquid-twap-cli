#!/usr/bin/env node
import { HyperliquidApiError } from '@siebly/hyperliquid-api';
import { parseCliArgs, UsageError } from './args.js';
import { runBook } from './commands/book.js';
import { runCancelAll } from './commands/cancel-all.js';
import { runLadder } from './commands/ladder.js';
import { runMarkets } from './commands/markets.js';
import { runPositions } from './commands/positions.js';
import { runTwap } from './commands/twap.js';
import { runNativeTwap } from './commands/native-twap.js';
import { loadDotEnv } from './hyperliquid.js';

const VERSION = '1.1.0';

const HELP = `hl-twap: Hyperliquid perpetuals CLI powered by @siebly/hyperliquid-api

Usage:
  hl-twap <command> [options]

Commands:
  markets      Perpetual overview: mid price, 24h volume, open interest, annualised funding
  book         L2 order book snapshot or live WebSocket stream
  ladder       Scaled limit order ladder (dry-run by default)
  twap         Time-weighted slice execution (dry-run by default)
  native-twap  Submit, monitor and cancel exchange-managed TWAP orders
  positions    Account margin summary, positions and open orders
  cancel-all   List or cancel open orders (dry-run by default)

Run "hl-twap <command> --help" for command options.
`;

const COMMAND_HELP: Record<string, string> = {
  markets: `Usage: hl-twap markets [--top N] [--sort volume|funding|oi] [--dex NAME|all] [--json] [--testnet]

  --top N        Number of markets to show (default 20)
  --sort FIELD   Sort by volume (default), funding or oi
  --dex NAME     Show a HIP-3 DEX, or all to show every HIP-3 DEX
  --json         Print JSON instead of a table
  --testnet      Use Hyperliquid testnet
`,
  book: `Usage: hl-twap book <COIN> [--levels N] [--once] [--duration SECONDS] [--testnet]

  COIN                 Perpetual name, or a HIP-3 name such as xyz:XYZ100
  --levels N           Depth levels to display (default 10, max 20)
  --once               Print one REST snapshot and exit
  --duration SECONDS   Stop the live stream after this many seconds
  --testnet            Use Hyperliquid testnet
`,
  ladder: `Usage: hl-twap ladder <COIN> <buy|sell> <TOTAL_SIZE> --from PRICE --to PRICE --levels N [options]

  --from PRICE    Price of the first level
  --to PRICE      Price of the last level
  --levels N      Number of evenly spaced price levels (1 to 100)
  --post-only     Use Alo (add liquidity only) instead of Gtc
  --reduce-only   Mark orders as reduce only
  --live          Submit the ladder (requires HYPERLIQUID_PRIVATE_KEY)
  --testnet       Use Hyperliquid testnet
`,
  twap: `Usage: hl-twap twap <COIN> <buy|sell> <TOTAL_SIZE> --slices N --interval SECONDS [options]

  --slices N               Number of slices
  --interval SECONDS       Seconds between slices (default 30, 0 sends slices back to back)
  --offset-bps BPS         Limit price offset from mid in the aggressive direction (default 5)
  --tif TIF                Ioc (default), Gtc or Alo
  --reduce-only            Mark orders as reduce only
  --dry-run                Explicit dry-run mode (default; cannot combine with --live)
  --plan                   Instant schedule preview from live L2 book without waiting between slices
  --max-spread-bps BPS     Guardrail: block slice if live top-of-book spread exceeds BPS
  --max-slippage-bps BPS   Guardrail: block slice if estimated L2 slippage exceeds BPS
  --max-notional-usd USD   Guardrail: block slice if estimated slice notional exceeds USD
  --out FILE               Export schedule to CSV, JSON or JSONL (inferred from extension)
  --format FMT             Explicit export format: csv, json or jsonl (requires --out)
  --live                   Submit each slice (requires HYPERLIQUID_PRIVATE_KEY)
  --testnet                Use Hyperliquid testnet
`,
  positions: `Usage: hl-twap positions [--address 0x...] [--dex NAME] [--json] [--testnet]

  --address 0x...  Account address (defaults to HYPERLIQUID_ACCOUNT_ADDRESS)
  --dex NAME       Show positions and open orders on one HIP-3 DEX
  --json           Print JSON instead of tables
  --testnet        Use Hyperliquid testnet
`,
  'native-twap': `Usage: hl-twap native-twap <list|watch|fills|report|submit|cancel> [options]

  list       Show exchange-managed TWAP orders (default)
  watch      Poll for changes to exchange-managed TWAP orders
  fills      Show or export TWAP fills
  report     Compare TWAP execution with market prices and volume
  submit     native-twap submit <COIN> <buy|sell> <SIZE> [--minutes N]
  cancel     native-twap cancel <ID>

  --address ADDRESS  Public account address (or HYPERLIQUID_ACCOUNT_ADDRESS)
  --coin COIN        Filter by perpetual, including HIP-3 names such as xyz:XYZ100
  --id ID            Filter list, watch, fills or report by TWAP ID
  --active           Show only active orders (list, watch)
  --limit N          Maximum orders to list or report (default 20)
  --days N           Days of fills or orders to report (default 7)
  --samples N        Watch samples (default 20)
  --interval SEC     Seconds between watch samples (default 15)
  --out FILE         Export list, fills or report to .csv, .json or .jsonl
  --save FILE        Save report input data to a .json archive (report)
  --from-file FILE   Generate a report offline from a saved archive (report)
  --minutes N        Duration of a submitted TWAP (default 30, minimum 5)
  --reduce-only      Only reduce an existing position (submit)
  --randomise        Randomise execution timing (submit)
  --live             Send submit or cancel (requires HYPERLIQUID_PRIVATE_KEY)
  --dry-run          Preview submit or cancel (default)
  --json             Print JSON
  --testnet          Use Hyperliquid testnet
`,
  'cancel-all': `Usage: hl-twap cancel-all [--coin COIN] [--live] [--testnet]

  --coin COIN  Only cancel orders for this coin
  --live       Cancel the listed orders (requires HYPERLIQUID_PRIVATE_KEY)
  --testnet    Use Hyperliquid testnet

  The account is read from HYPERLIQUID_ACCOUNT_ADDRESS.
`,
};

function printHelp(topic?: string): void {
  if (topic && COMMAND_HELP[topic]) {
    console.log(COMMAND_HELP[topic]);
    return;
  }
  console.log(HELP);
}

export async function main(argv: string[]): Promise<number> {
  loadDotEnv();
  let parsed;
  try {
    parsed = parseCliArgs(argv);
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`Error: ${error.message}`);
      return 2;
    }
    throw error;
  }

  switch (parsed.command) {
    case 'help':
      printHelp(parsed.topic);
      return 0;
    case 'version':
      console.log(VERSION);
      return 0;
    case 'markets':
      await runMarkets(parsed);
      return 0;
    case 'book':
      await runBook(parsed);
      return 0;
    case 'ladder':
      await runLadder(parsed);
      return 0;
    case 'twap':
      await runTwap(parsed);
      return 0;
    case 'native-twap':
      await runNativeTwap(parsed);
      return 0;
    case 'positions':
      await runPositions(parsed);
      return 0;
    case 'cancel-all':
      await runCancelAll(parsed);
      return 0;
  }
}

main(process.argv.slice(2))
  .then((code) => {
    if (code !== 0) {
      process.exitCode = code;
    }
  })
  .catch((error: unknown) => {
    if (error instanceof UsageError) {
      console.error(`Error: ${error.message}`);
      process.exitCode = 2;
      return;
    }
    if (error instanceof HyperliquidApiError) {
      console.error(`Hyperliquid API error: ${error.message}`);
      process.exitCode = 1;
      return;
    }
    console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
