import type { PositionsOptions } from '../args.js';
import { assertAddress, UsageError } from '../args.js';
import { createRestClient, resolveHip3Dex } from '../hyperliquid.js';
import { decimalToString, parseDecimal } from '../decimal.js';
import { formatPercent, formatPriceDisplay, formatUsd, renderTable } from '../table.js';

export async function runPositions(options: PositionsOptions): Promise<void> {
  const address = options.address ?? process.env.HYPERLIQUID_ACCOUNT_ADDRESS?.trim();
  if (!address) {
    throw new UsageError('Provide an account with --address 0x... or set HYPERLIQUID_ACCOUNT_ADDRESS');
  }
  assertAddress(address);

  const client = createRestClient(options.testnet);
  const dex = options.dex ? await resolveHip3Dex(client, options.dex) : undefined;
  const account = { user: address, ...(dex ? { dex } : {}) };
  const [summary, openOrders] = await Promise.all([
    client.getPerpAccountSummary(account),
    client.getOpenOrders(account),
  ]);

  if (options.json) {
    console.log(JSON.stringify({ network: options.testnet ? 'testnet' : 'mainnet', ...(dex ? { dex } : {}), address, summary, openOrders }, null, 2));
    return;
  }

  console.log(`Account ${address} (${options.testnet ? 'testnet' : 'mainnet'})${dex ? ', HIP-3 DEX ' + dex : ''}\n`);
  console.log(`Account value      ${formatUsd(Number(summary.marginSummary.accountValue))} USD`);
  console.log(`Total position     ${formatUsd(Number(summary.marginSummary.totalNtlPos))} USD`);
  console.log(`Margin used        ${formatUsd(Number(summary.marginSummary.totalMarginUsed))} USD`);
  console.log(`Withdrawable       ${formatUsd(Number(summary.withdrawable))} USD\n`);

  console.log(`Positions (${summary.assetPositions.length})`);
  if (summary.assetPositions.length === 0) {
    console.log('  No open positions.');
  } else {
    console.log(
      renderTable(
        [
          { header: 'Coin' },
          { header: 'Side' },
          { header: 'Size', align: 'right' },
          { header: 'Entry', align: 'right' },
          { header: 'Value (USD)', align: 'right' },
          { header: 'Unrealised PnL', align: 'right' },
          { header: 'ROE', align: 'right' },
          { header: 'Liq. price', align: 'right' },
          { header: 'Leverage', align: 'right' },
        ],
        summary.assetPositions.map(({ position }) => {
          const size = Number(position.szi);
          const liq = position.liquidationPx === null ? null : trimPrice(position.liquidationPx);
          return [
            position.coin,
            size >= 0 ? 'long' : 'short',
            decimalToString(parseDecimal(position.szi.replace(/^-/, ''))),
            formatPriceDisplay(position.entryPx === null ? null : decimalToString(parseDecimal(position.entryPx))),
            formatUsd(Number(position.positionValue)),
            formatUsd(Number(position.unrealizedPnl)),
            formatPercent(Number(position.returnOnEquity) * 100),
            formatPriceDisplay(liq),
            `${position.leverage.value}x ${position.leverage.type}`,
          ];
        }),
      ),
    );
  }

  console.log(`\nOpen orders (${openOrders.length})`);
  if (openOrders.length === 0) {
    console.log('  No open orders.');
  } else {
    console.log(
      renderTable(
        [
          { header: 'Coin' },
          { header: 'Side' },
          { header: 'Price', align: 'right' },
          { header: 'Size', align: 'right' },
          { header: 'Order ID', align: 'right' },
        ],
        openOrders.map((order) => [
          order.coin,
          order.side === 'B' ? 'buy' : 'sell',
          formatPriceDisplay(order.limitPx),
          order.sz,
          String(order.oid),
        ]),
      ),
    );
  }
}

/** Trims floating point noise from a price string to at most 6 significant figures. */
function trimPrice(price: string): string {
  const value = Number(price);
  if (!Number.isFinite(value)) {
    return price;
  }
  return decimalToString(parseDecimal(Number(value.toPrecision(6)).toString()));
}
