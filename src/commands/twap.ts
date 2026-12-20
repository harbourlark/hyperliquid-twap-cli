import type { TwapOptions } from '../args.js';
import { createRestClient, findMarket, loadPerpMarkets, midPriceOf, requirePrivateKey } from '../hyperliquid.js';
import { describeOutcome, readOrderOutcomes, toOrderWire } from '../orders.js';
import { formatPriceDisplay } from '../table.js';
import { offsetPrice, planSliceSizes } from '../twap.js';

function sleep(ms: number, signal: { interrupted: boolean }): Promise<void> {
  return new Promise((resolve) => {
    const start = Date.now();
    const timer = setInterval(() => {
      if (signal.interrupted || Date.now() - start >= ms) {
        clearInterval(timer);
        resolve();
      }
    }, Math.min(100, Math.max(10, ms)));
  });
}

export async function runTwap(options: TwapOptions): Promise<void> {
  if (options.live) {
    requirePrivateKey();
  }
  const client = createRestClient(options.testnet, options.live);
  const initialMarkets = await loadPerpMarkets(client);
  const market = findMarket(initialMarkets, options.coin);
  const coin = market.asset.name;
  const szDecimals = market.asset.szDecimals;
  const plan = planSliceSizes(options.totalSize, options.slices, szDecimals);

  const network = options.testnet ? 'testnet' : 'mainnet';
  console.log(
    `${coin} ${options.side} TWAP (${network}): ${plan.totalSize} ${coin} in ${options.slices} slice${options.slices === 1 ? '' : 's'}, every ${options.interval}s, offset ${options.offsetBps} bps, tif ${options.tif}${options.reduceOnly ? ', reduce only' : ''}`,
  );
  console.log(`Mode: ${options.live ? 'LIVE' : 'dry-run'}   szDecimals ${szDecimals}, asset index ${market.index}\n`);

  const signal = { interrupted: false };
  const onInterrupt = (): void => {
    if (!signal.interrupted) {
      signal.interrupted = true;
      console.log('\nInterrupt received, finishing the current slice and stopping...');
    }
  };
  process.on('SIGINT', onInterrupt);

  let submitted = 0;
  let filledSize = 0;
  let filledNotional = 0;
  let rejected = 0;
  let attempted = 0;

  try {
    for (let i = 0; i < plan.sizes.length; i += 1) {
      if (signal.interrupted) {
        break;
      }
      const size = plan.sizes[i] ?? '0';
      const markets = i === 0 ? initialMarkets : await loadPerpMarkets(client);
      const mid = midPriceOf(findMarket(markets, coin));
      const price = offsetPrice(mid, options.side, options.offsetBps, szDecimals);
      attempted += 1;
      const label = `Slice ${i + 1}/${plan.sizes.length}`;

      if (!options.live) {
        console.log(
          `${label}: mid ${formatPriceDisplay(mid)}  ->  ${options.side} ${size} ${coin} at ${formatPriceDisplay(price)} (${options.tif})  [dry-run]`,
        );
      } else {
        const response = await client.submitOrder({
          orders: [
            toOrderWire({
              coin,
              side: options.side,
              price,
              size,
              tif: options.tif,
              reduceOnly: options.reduceOnly,
            }),
          ],
          grouping: 'na',
        });
        const outcome = readOrderOutcomes(response, 1)[0] ?? { status: 'unknown' as const };
        if (outcome.status === 'error') {
          rejected += 1;
        } else {
          submitted += 1;
        }
        if (outcome.status === 'filled' && outcome.filledSize && outcome.averagePrice) {
          filledSize += Number(outcome.filledSize);
          filledNotional += Number(outcome.filledSize) * Number(outcome.averagePrice);
        }
        console.log(
          `${label}: mid ${formatPriceDisplay(mid)}  ->  ${options.side} ${size} ${coin} at ${formatPriceDisplay(price)} (${options.tif})  ${describeOutcome(outcome)}`,
        );
      }

      if (i < plan.sizes.length - 1 && options.interval > 0 && !signal.interrupted) {
        await sleep(options.interval * 1000, signal);
      }
    }
  } finally {
    process.off('SIGINT', onInterrupt);
  }

  const remaining = plan.sizes.length - attempted;
  console.log('');
  if (options.live) {
    const avg = filledSize > 0 ? formatPriceDisplay((filledNotional / filledSize).toFixed(6).replace(/0+$/, '').replace(/\.$/, '')) : '-';
    console.log(
      `Summary: ${submitted} slice${submitted === 1 ? '' : 's'} accepted, ${rejected} rejected, ${remaining} not submitted. Filled ${filledSize} ${coin}, average fill price ${avg}.`,
    );
    if (rejected > 0) {
      process.exitCode = 1;
    }
  } else {
    console.log(
      `Summary (dry-run): ${attempted} of ${plan.sizes.length} slices planned, ${remaining} remaining. No orders were submitted. Add --live to execute.`,
    );
  }
  if (signal.interrupted) {
    process.exitCode = 130;
  }
}
