# hyperliquid-twap-cli

A fast, zero-bloat TypeScript CLI for Hyperliquid perpetuals, powered by [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api), the leading community maintained open-source SDK for Hyperliquid.

![hyperliquid-twap-cli live terminal demo](https://raw.githubusercontent.com/harbourlark/hyperliquid-twap-cli/main/assets/demo.gif)

It gives you a live market overview, order book snapshots and streams, scaled limit order ladders, time-weighted (TWAP) slice execution, account positions and cancel-all, all from one small binary with no CLI framework dependencies.

## Features

- **Market overview**: mid price, 24h notional volume, open interest and annualised funding for every perpetual, sortable by volume, funding or open interest.
- **Order book**: one REST snapshot or a live WebSocket stream of top-of-book updates, with spread in USD and basis points.
- **Scaled ladders**: evenly spaced limit order ladders between two prices, with canonical Hyperliquid price and size formatting, notional per level and weighted average entry.
- **TWAP execution**: splits a total size into slices, refreshes the live mid before each slice and prices each slice with a basis point offset.
- **Account view**: margin summary, open positions and open orders for any address.
- **Cancel all**: lists open orders in dry-run mode, optionally filtered by coin, and cancels them with `--live`.
- **Safe by default**: `ladder`, `twap` and `cancel-all` run as dry-runs unless you add `--live`.
- **Mainnet and testnet**: add `--testnet` to any command.

## Requirements

- Node.js 20 or newer

## Installation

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
hl-twap markets [--top N] [--sort volume|funding|oi] [--json] [--testnet]
hl-twap book <COIN> [--levels N] [--once] [--duration SECONDS] [--testnet]
hl-twap ladder <COIN> <buy|sell> <TOTAL_SIZE> --from <PRICE> --to <PRICE> --levels <N> [--post-only] [--reduce-only] [--live] [--testnet]
hl-twap twap <COIN> <buy|sell> <TOTAL_SIZE> --slices <N> --interval <SECONDS> [--offset-bps <BPS>] [--tif Ioc|Gtc|Alo] [--reduce-only] [--live] [--testnet]
hl-twap positions [--address 0x...] [--testnet] [--json]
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
# Dry-run with a short interval for a quick preview
node dist/cli.js twap ETH buy 0.2 --slices 2 --interval 1

# Passive sell slices that rest 10 bps above mid
node dist/cli.js twap ETH sell 1 --slices 5 --interval 60 --offset-bps -10 --tif Alo
```

Example output:

```text
ETH buy TWAP (mainnet): 0.2 ETH in 2 slices, every 1s, offset 5 bps, tif Ioc
Mode: dry-run   szDecimals 4, asset index 1

Slice 1/2: mid 1,544.25  ->  buy 0.1 ETH at 1,545 (Ioc)  [dry-run]
Slice 2/2: mid 1,544.15  ->  buy 0.1 ETH at 1,544.9 (Ioc)  [dry-run]

Summary (dry-run): 2 of 2 slices planned, 0 remaining. No orders were submitted. Add --live to execute.
```

`--offset-bps` moves the limit price away from the live mid in the aggressive direction: above mid for buys and below mid for sells. A negative value places slices passively. The default is 5 bps with `Ioc`. Press Ctrl+C to stop a running TWAP; the CLI finishes the current slice and prints a summary of accepted, rejected and remaining slices.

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

- Use a dedicated Hyperliquid API Wallet (Agent Wallet) for `HYPERLIQUID_PRIVATE_KEY`. API wallets can trade on behalf of your account and have no withdrawal permissions.
- Never use your main wallet private key, and never commit `.env` or share private keys.
- `ladder`, `twap` and `cancel-all` are dry-runs by default. Review the dry-run output before adding `--live`.
- Start on testnet with `--testnet` and small sizes before running live orders on mainnet.
- The account address is public information; the private key is the secret that signs orders.

## Development

```bash
npm run typecheck   # strict TypeScript checks
npm run build       # compile to dist/
npm test            # unit tests with node:test
```

The unit tests cover canonical price and size formatting, ladder generation, TWAP slice sizing and offset pricing, and CLI argument parsing.

## Resources

- [`@siebly/hyperliquid-api` on npm](https://www.npmjs.com/package/@siebly/hyperliquid-api)
- [Siebly Hyperliquid SDK documentation](https://sieblyio.github.io/docs/hyperliquid/)
- [Siebly blog](https://blog.siebly.io/)
- [Hyperliquid order examples with JavaScript on testnet](https://blog.siebly.io/hyperliquid-testnet-order-javascript/)

## Licence

[MIT](LICENSE)
