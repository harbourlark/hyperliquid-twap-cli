# hyperliquid-twap-cli

A fast, zero-bloat TypeScript CLI for Hyperliquid perpetuals, powered by [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api), the leading community maintained open-source SDK for Hyperliquid.

![hyperliquid-twap-cli live terminal demo](https://raw.githubusercontent.com/harbourlark/hyperliquid-twap-cli/main/assets/demo.gif)

It gives you a live market overview, order book snapshots and streams, scaled limit order ladders, time-weighted (TWAP) slice execution, account positions and cancel-all, all from one small binary with no CLI framework dependencies.

## Features

- **Market overview**: mid price, 24h notional volume, open interest and annualised funding for every perpetual, sortable by volume, funding or open interest.
- **Order book**: one REST snapshot or a live WebSocket stream of top-of-book updates, with spread in USD and basis points.
- **Scaled ladders**: evenly spaced limit order ladders between two prices, with canonical Hyperliquid price and size formatting, notional per level and weighted average entry.
- **TWAP execution and L2 impact preview**: splits a total size into slices, previews live L2 order-book slippage comparing a single market order against sliced execution (estimated VWAP, slippage in bps and USD savings), checks execution guardrails and exports schedules to CSV, JSON or JSONL.
- **Native Hyperliquid TWAP orders**: submit orders that Hyperliquid executes without keeping the CLI running, track progress from fills, export fills and cancel individual orders.
- **Account view**: margin summary, open positions and open orders for any address.
- **Cancel all**: lists open orders in dry-run mode, optionally filtered by coin, and cancels them with `--live`.
- **Safe by default**: `ladder`, `twap` and `cancel-all` run as dry-runs unless you add `--live`.
- **Mainnet and testnet**: add `--testnet` to any command.

## Requirements

- Node.js 20 or newer

## Installation

From npm, with Node.js 20 or newer:

```bash
# Run without installing
npx --yes hyperliquid-twap-cli --help

# Or install globally, which adds the hl-twap command
npm install -g hyperliquid-twap-cli
hl-twap --help
```

Or from a clone of this repository:

```bash
git clone https://github.com/harbourlark/hyperliquid-twap-cli.git
cd hyperliquid-twap-cli
npm install
npm run build
npm link   # optional, makes the "hl-twap" command available globally
```

Run commands with `node dist/cli.js` or, after `npm link`, with `hl-twap`.

## Configuration

Copy `.env.example` to `.env` and fill in the values you need. Public commands such as `markets` and `book` need no credentials.

| Variable | Used by | Description |
| --- | --- | --- |
| `HYPERLIQUID_PRIVATE_KEY` | `ladder --live`, `twap --live`, `cancel-all --live` | Private key of a dedicated Hyperliquid API Wallet (Agent Wallet). |
| `HYPERLIQUID_ACCOUNT_ADDRESS` | `positions`, `cancel-all` | Public address of the main account the API wallet trades for. |

## Commands

```text
hl-twap markets [--top N] [--sort volume|funding|oi] [--dex NAME|all] [--json] [--testnet]
hl-twap book <COIN> [--levels N] [--once] [--duration SECONDS] [--testnet]
hl-twap ladder <COIN> <buy|sell> <TOTAL_SIZE> --from <PRICE> --to <PRICE> --levels <N> [--post-only] [--reduce-only] [--live] [--testnet]
hl-twap twap <COIN> <buy|sell> <TOTAL_SIZE> --slices <N> --interval <SECONDS> [--offset-bps <BPS>] [--tif Ioc|Gtc|Alo] [--reduce-only] [--dry-run] [--plan] [--max-spread-bps <BPS>] [--max-slippage-bps <BPS>] [--max-notional-usd <USD>] [--out <FILE>] [--format csv|json|jsonl] [--live] [--testnet]
hl-twap native-twap <list|watch|fills|report|submit|cancel> [options]
hl-twap positions [--address 0x...] [--dex NAME] [--testnet] [--json]
hl-twap cancel-all [--coin <COIN>] [--live] [--testnet]
```

Run `hl-twap <command> --help` for the options of a single command.

### markets

```bash
node dist/cli.js markets --top 5
node dist/cli.js markets --sort funding --top 10 --json
```

Example output:

```text
Hyperliquid perpetuals (mainnet), top 5 of 178 by volume

#  Coin  Mid price  24h volume (USD)  Open interest  OI (USD)  Funding (ann.)  Max lev.
-  ----  ---------  ----------------  -------------  --------  --------------  --------
1  BTC    46,471.5             1.53B      46,863.85     2.18B         +10.95%       40x
2  ETH    1,544.25           533.60M     749,079.37     1.16B          +5.26%       25x
3  HYPE    65.8645           186.63M  18,772,266.24     1.24B         +10.95%       10x
```

Funding is the hourly rate annualised over 24 x 365 hours.

### HIP-3 markets

```bash
node dist/cli.js markets --dex xyz --top 10
node dist/cli.js markets --dex all --sort oi --json
node dist/cli.js book xyz:XYZ100 --once
node dist/cli.js positions --address 0xYourAccountAddress --dex xyz
```

These read-only commands list HIP-3 perpetual markets, show or stream a HIP-3 order book, and read an account's positions and open orders on one HIP-3 DEX. No private key is required. Without `--dex`, `markets` and `positions` use the main perpetual DEX. The `ladder`, `twap` and `cancel-all` commands also use the main DEX. See the [Hyperliquid HIP-3 API guide](https://docs.siebly.com/hyperliquid/guides/hyperliquid-hip3-api.html).

### book

```bash
# Snapshot via REST
node dist/cli.js book BTC --once --levels 5

# Live stream via WebSocket, stops after 4 seconds or on Ctrl+C
node dist/cli.js book BTC --duration 4 --levels 3
```

Example snapshot:

```text
BTC order book snapshot (mainnet) at 07:26:47.075 UTC

Bid total  Bid size  Orders       Bid  Ask       Orders  Ask size  Ask total
---------  --------  ------  --------  --------  ------  --------  ---------
  1.95226   1.95226      14  46,471.0  46,472.0      26  16.89672   16.89672
  2.33683   0.38457       2  46,470.0  46,473.0       1   0.08607   16.98279

Mid 46,471.5   Spread 1 USD (0.22 bps)
```

The live stream uses the fast L2 book feed and sets a 5 second connection timeout, so it connects reliably on slower links.

### ladder

```bash
# Dry-run (default): prints the ladder without submitting anything
node dist/cli.js ladder BTC buy 0.1 --from 46200 --to 45000 --levels 4

# Submit the ladder on testnet
node dist/cli.js ladder BTC buy 0.1 --from 46200 --to 45000 --levels 4 --post-only --live --testnet
```

Example output:

```text
BTC buy ladder (mainnet), asset index 0, szDecimals 5, mid 46,446.5
Mode: dry-run   Time in force: Gtc

Level   Price   Size  Notional (USD)  From mid
-----  ------  -----  --------------  --------
    1  46,200  0.025        1,155.00    -0.53%
    2  45,800  0.025        1,145.00    -1.39%
    3  45,400  0.025        1,135.00    -2.25%
    4  45,000  0.025        1,125.00    -3.11%

Total size 0.1 BTC   Total notional 4,560.00 USD   Weighted average entry 45,600

Dry-run: no orders were submitted. Add --live to submit this ladder.
```

Prices follow the Hyperliquid perpetual rules: up to 5 significant figures, at most `6 - szDecimals` decimal places, integer prices always allowed, and no trailing zeros. Sizes use `szDecimals` and are split evenly in whole lots, with any remainder lots assigned to the first levels. All levels are submitted together as one batch with `submitOrder`. Ladders use `Gtc`, or `Alo` with `--post-only`.

### twap

```bash
# Instant dry-run schedule plan with live L2 impact preview, guardrails and CSV export
node dist/cli.js twap SOL buy 1500 --slices 5 --interval 30 --dry-run --plan \
  --max-spread-bps 3 --max-slippage-bps 5 --max-notional-usd 25000 --out sol-plan.csv

# Timed dry-run refreshing the live L2 book before each slice
node dist/cli.js twap ETH buy 0.2 --slices 2 --interval 1

# Passive sell slices that rest 10 bps above mid, exporting an audit trail in JSONL
node dist/cli.js twap ETH sell 1 --slices 5 --interval 60 --offset-bps -10 --tif Alo --plan --out eth-plan.jsonl
```

Example output:

```text
SOL buy TWAP (mainnet): 1500 SOL in 5 slices, every 30s, offset 5 bps, tif Ioc
Mode: plan (instant dry-run)   szDecimals 2, asset index 5
Guardrails: max spread 3.00 bps, max slippage 5.00 bps, max slice notional $25,000.00

L2 impact preview (SOL asks: 2165.46 SOL / $124,425.06 across 20 levels, mid 57.4505, spread 0.17 bps):
Strategy             Est. VWAP  Slippage (bps)  Est. notional (USD)  L2 depth
-------------------  ---------  --------------  -------------------  -----------------
Single market order  57.454897            0.77            86,182.35  15/20 levels
TWAP (5 slices)         57.451            0.09            86,176.50  1/20 levels/slice
Estimated savings from slicing: $5.85 (0.68 bps vs single market order, assuming book replenishment).

Slice 1/5: mid 57.4505  ->  buy 300 SOL at 57.479 (Ioc, est. slip 0.09 bps)  [plan]
Slice 2/5: mid 57.4505  ->  buy 300 SOL at 57.479 (Ioc, est. slip 0.09 bps)  [plan]
Slice 3/5: mid 57.4505  ->  buy 300 SOL at 57.479 (Ioc, est. slip 0.09 bps)  [plan]
Slice 4/5: mid 57.4505  ->  buy 300 SOL at 57.479 (Ioc, est. slip 0.09 bps)  [plan]
Slice 5/5: mid 57.4505  ->  buy 300 SOL at 57.479 (Ioc, est. slip 0.09 bps)  [plan]

Schedule written to sol-plan.csv (csv, 5 slices).

Summary (plan): 5 of 5 slices ready, 0 remaining. No orders were submitted. Add --live to execute.
```

- **L2 impact preview**: fetches the live order book via `RestClient.getOrderBook()` and compares a single lump-sum market order against sliced TWAP execution (estimated VWAP, slippage in bps, visible L2 levels consumed and estimated USD savings).
- **Execution guardrails**: `--max-spread-bps`, `--max-slippage-bps` and `--max-notional-usd` (per-slice notional cap) flag and block slices when the live book is too wide or thin. Blocked slices are never submitted even with `--live`, and the CLI exits with status `1` when any slice is blocked.
- **Schedule export**: `--out <file>` writes the full slice schedule and guardrail status to CSV, JSON or JSONL (inferred from the extension or set explicitly with `--format csv|json|jsonl`). Combine with `--plan` for an instant dry-run export without sleeping between slices.
- **Pricing and interrupts**: `--offset-bps` moves the limit price away from the live mid in the aggressive direction (above mid for buys, below mid for sells; negative values place slices passively). Default is 5 bps with `Ioc`. Press Ctrl+C to stop a running TWAP; the CLI finishes the current slice and prints a summary of accepted, rejected, blocked and remaining slices.

### native-twap

Unlike `twap`, which sends slices from your computer, `native-twap` uses Hyperliquid's built-in TWAP orders. The exchange continues executing these orders after the CLI exits. Native and HIP-3 perpetuals are supported.

```bash
node dist/cli.js native-twap list --address 0xYourAccountAddress --active
node dist/cli.js native-twap watch --address 0xYourAccountAddress --samples 20 --interval 15
node dist/cli.js native-twap fills --address 0xYourAccountAddress --days 7 --out twap-fills.csv

# Dry-run by default; add --live to submit
node dist/cli.js native-twap submit ETH buy 0.1 --minutes 30 --randomise --testnet
node dist/cli.js native-twap cancel 123 --address 0xYourAccountAddress --testnet
```

Active order progress is calculated from executed fills when the original history entry is out of date. Watch JSON output is one JSON array per changed sample. Run `hl-twap native-twap --help` for all options.

#### native-twap execution reports

Generate a read-only execution report for native TWAP orders, including HIP-3 markets:

```bash
node dist/cli.js native-twap report --address 0xYourAccountAddress --days 7 --out execution.csv --save execution-data.json
node dist/cli.js native-twap report --address 0xYourAccountAddress --id 123 --json
node dist/cli.js native-twap report --from-file execution-data.json --coin ETH --out eth-execution.json
```

Each report shows completion, average execution price, volume participation, maker percentage and comparisons with the arrival price, estimated market VWAP and estimated market TWAP. Positive slippage in basis points means the average execution price was higher for a buy or lower for a sell than the benchmark. The arrival price is the opening price of the first available candle. Market benchmarks use the typical price of each candle, distributed across boundary candles according to time overlap. The command selects the shortest candle interval available for the age of the order. Missing candle data produces empty benchmark values.

Live reports select orders created or updated within `--days` (default 7), plus active orders, and load each selected order from its beginning. `--id` selects a specific order regardless of age. Offline reports reuse the saved data without network requests and support `--id`, `--coin` and `--limit`. Reports use public account data and do not require a private key.


See the [Hyperliquid orders guide](https://docs.siebly.com/hyperliquid/guides/orders.html) to place orders in your own TypeScript application.

### positions


```bash
node dist/cli.js positions --address 0xYourAccountAddress
node dist/cli.js positions --json
```

Shows account value, margin used, withdrawable balance, open positions (side, size, entry, value, unrealised PnL, ROE, liquidation price and leverage) and open orders.

### cancel-all

```bash
# Dry-run: lists the orders that would be cancelled
node dist/cli.js cancel-all
node dist/cli.js cancel-all --coin ETH

# Cancel them
node dist/cli.js cancel-all --coin ETH --live
```

## Security

- Use a dedicated Hyperliquid API Wallet (Agent Wallet) for `HYPERLIQUID_PRIVATE_KEY`. API wallets can trade on behalf of your account and have no withdrawal permissions. Grant any exchange API keys only the minimum permissions needed and restrict them with a strict IP whitelist.
- Never use your main wallet private key, and never commit `.env` or share private keys.
- `ladder`, `twap` and `cancel-all` are dry-runs by default. Review the dry-run output before adding `--live`.
- Use `--testnet` to check that ladder, TWAP and cancellation orders are signed and submitted as expected without risking real money.
- The account address is public information; the private key is the secret that signs orders.

## Development

```bash
npm run typecheck   # strict TypeScript checks
npm run build       # compile to dist/
npm test            # unit tests with node:test
```

The unit tests cover canonical price and size formatting, ladder generation, TWAP slice sizing and offset pricing, L2 order-book impact and slippage maths, execution guardrails, CSV/JSON/JSONL schedule export and CLI argument parsing.

## Resources

- [`@siebly/hyperliquid-api` on npm](https://www.npmjs.com/package/@siebly/hyperliquid-api)
- [Hyperliquid TypeScript SDK docs](https://docs.siebly.com/hyperliquid/)
- [Siebly blog](https://blog.siebly.io/)
- [Hyperliquid order examples with JavaScript on testnet](https://blog.siebly.io/hyperliquid-testnet-order-javascript/)
- Related video walkthrough: [Hyperliquid VWAP Execution Bot in TypeScript: SDK Tutorial](https://youtu.be/GLOr6uYqF8s)

## Licence

[MIT](LICENSE)
