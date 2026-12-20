import type { CancelAllOptions } from '../args.js';
import { UsageError } from '../args.js';
import { createRestClient, requirePrivateKey } from '../hyperliquid.js';
import { formatPriceDisplay, renderTable } from '../table.js';

export async function runCancelAll(options: CancelAllOptions): Promise<void> {
  const address = process.env.HYPERLIQUID_ACCOUNT_ADDRESS?.trim();
  if (!address) {
    throw new UsageError('Set HYPERLIQUID_ACCOUNT_ADDRESS to the main account address to list open orders');
  }
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) {
    throw new UsageError('HYPERLIQUID_ACCOUNT_ADDRESS must be a 42 character hex string starting with 0x');
  }
  if (options.live) {
    requirePrivateKey();
  }

  const client = createRestClient(options.testnet, options.live);
  const openOrders = await client.getOpenOrders({ user: address });
  const coinFilter = options.coin?.toLowerCase();
  const targets = coinFilter ? openOrders.filter((order) => order.coin.toLowerCase() === coinFilter) : openOrders;

  console.log(
    `Open orders for ${address} (${options.testnet ? 'testnet' : 'mainnet'})${options.coin ? `, coin ${options.coin}` : ''}: ${targets.length}\n`,
  );
  if (targets.length === 0) {
    console.log('Nothing to cancel.');
    return;
  }
  console.log(
    renderTable(
      [
        { header: 'Coin' },
        { header: 'Side' },
        { header: 'Price', align: 'right' },
        { header: 'Size', align: 'right' },
        { header: 'Order ID', align: 'right' },
      ],
      targets.map((order) => [
        order.coin,
        order.side === 'B' ? 'buy' : 'sell',
        formatPriceDisplay(order.limitPx),
        order.sz,
        String(order.oid),
      ]),
    ),
  );

  if (!options.live) {
    console.log(`\nDry-run: ${targets.length} order${targets.length === 1 ? '' : 's'} would be cancelled. Add --live to cancel.`);
    return;
  }

  const response = await client.cancelOrders({
    cancels: targets.map((order) => ({ a: order.coin, o: order.oid })),
  });
  if (response.status === 'err') {
    throw new Error(`Cancel request rejected: ${response.response}`);
  }
  let cancelled = 0;
  response.response.data.statuses.forEach((status, index) => {
    const order = targets[index];
    if (status === 'success') {
      cancelled += 1;
      console.log(`  Cancelled ${order?.coin ?? ''} order ${order?.oid ?? ''}`);
    } else {
      console.log(`  Could not cancel ${order?.coin ?? ''} order ${order?.oid ?? ''}: ${status.error}`);
    }
  });
  console.log(`\nCancelled ${cancelled} of ${targets.length} orders.`);
  if (cancelled < targets.length) {
    process.exitCode = 1;
  }
}
