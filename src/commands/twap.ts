import type { TwapOptions } from '../args.js';
import { createRestClient, findMarket, loadPerpMarkets, midPriceOf, requirePrivateKey } from '../hyperliquid.js';
import {
  compareLumpSumVsTwap,
  estimateBookFill,
  evaluateSliceGuardrails,
  formatGuardrailsSummary,
  hasGuardrails,
  renderImpactPreview,
  summariseOrderBook,
  type GuardrailConfig,
} from '../impact.js';
import { describeOutcome, readOrderOutcomes, toOrderWire } from '../orders.js';
import {
  writeScheduleExport,
  type ScheduleReport,
  type ScheduledSlice,
} from '../schedule.js';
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

function trimDecimal(value: number): string {
  return value.toFixed(8).replace(/0+$/, '').replace(/\.$/, '');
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

  const initialBook = await client.getOrderBook({ coin });
  if (!initialBook) {
    throw new Error(`No L2 order book available for ${coin}`);
  }

  const impact = compareLumpSumVsTwap(initialBook, options.side, plan.sizes);
  const guardrails: GuardrailConfig = {
    ...(options.maxSpreadBps !== undefined ? { maxSpreadBps: options.maxSpreadBps } : {}),
    ...(options.maxSlippageBps !== undefined ? { maxSlippageBps: options.maxSlippageBps } : {}),
    ...(options.maxNotionalUsd !== undefined ? { maxNotionalUsd: options.maxNotionalUsd } : {}),
  };

  const network = options.testnet ? 'testnet' : 'mainnet';
  const mode: 'plan' | 'dry-run' | 'live' = options.live ? 'live' : options.plan ? 'plan' : 'dry-run';
  const modeLabel = options.live ? 'LIVE' : options.plan ? 'plan (instant dry-run)' : 'dry-run';

  console.log(
    `${coin} ${options.side} TWAP (${network}): ${plan.totalSize} ${coin} in ${options.slices} slice${options.slices === 1 ? '' : 's'}, every ${options.interval}s, offset ${options.offsetBps} bps, tif ${options.tif}${options.reduceOnly ? ', reduce only' : ''}`,
  );
  console.log(`Mode: ${modeLabel}   szDecimals ${szDecimals}, asset index ${market.index}`);
  if (hasGuardrails(guardrails)) {
    console.log(`Guardrails: ${formatGuardrailsSummary(guardrails)}`);
  }
  console.log('');
  console.log(renderImpactPreview(impact, coin));
  console.log('');

  const signal = { interrupted: false };
  const onInterrupt = (): void => {
    if (!signal.interrupted) {
      signal.interrupted = true;
      console.log('\nInterrupt received, finishing the current slice and stopping...');
    }
  };
  process.on('SIGINT', onInterrupt);

  const startMs = Date.now();
  const schedule: ScheduledSlice[] = [];
  let planned = 0;
  let submitted = 0;
  let filled = 0;
  let filledSize = 0;
  let filledNotional = 0;
  let rejected = 0;
  let blocked = 0;
  let attempted = 0;

  try {
    for (let i = 0; i < plan.sizes.length; i += 1) {
      if (signal.interrupted) {
        break;
      }
      const size = plan.sizes[i] ?? '0';
      const numericSize = Number(size);
      const book =
        i === 0 || options.plan
          ? initialBook
          : ((await client.getOrderBook({ coin })) ?? initialBook);
      const bookSummary = summariseOrderBook(book, options.side);
      const mid =
        bookSummary.mid > 0
          ? trimDecimal(bookSummary.mid)
          : midPriceOf(findMarket(initialMarkets, coin));
      const price = offsetPrice(mid, options.side, options.offsetBps, szDecimals);
      const fill = estimateBookFill(book, options.side, numericSize);
      const check = evaluateSliceGuardrails({
        spreadBps: bookSummary.spreadBps,
        fill,
        guardrails,
      });

      attempted += 1;
      const label = `Slice ${i + 1}/${plan.sizes.length}`;
      const scheduledAt = options.plan
        ? new Date(startMs + i * options.interval * 1000).toISOString()
        : new Date().toISOString();

      const baseRecord = {
        sliceIndex: i + 1,
        totalSlices: plan.sizes.length,
        scheduledAt,
        coin,
        side: options.side,
        size,
        midPrice: mid,
        limitPrice: price,
        tif: options.tif,
        reduceOnly: options.reduceOnly,
        spreadBps: Number(bookSummary.spreadBps.toFixed(4)),
        estimatedVwap: Number(fill.vwap.toFixed(8)),
        estimatedSlippageBps: Number(fill.slippageBps.toFixed(4)),
        estimatedNotionalUsd: Number(fill.notionalUsd.toFixed(2)),
        bookCovered: fill.covered,
      };

      if (!check.passed) {
        blocked += 1;
        schedule.push({
          ...baseRecord,
          status: 'blocked',
          guardrailReasons: check.reasons,
        });
        console.log(
          `${label}: mid ${formatPriceDisplay(mid)}  ->  ${options.side} ${size} ${coin} at ${formatPriceDisplay(price)} (${options.tif})  [BLOCKED: ${check.reasons.join('; ')}]`,
        );
      } else if (!options.live) {
        planned += 1;
        schedule.push({
          ...baseRecord,
          status: 'planned',
          guardrailReasons: [],
        });
        const slipLabel = `est. slip ${fill.slippageBps.toFixed(2)} bps`;
        const tag = options.plan ? 'plan' : 'dry-run';
        console.log(
          `${label}: mid ${formatPriceDisplay(mid)}  ->  ${options.side} ${size} ${coin} at ${formatPriceDisplay(price)} (${options.tif}, ${slipLabel})  [${tag}]`,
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
        let status: ScheduledSlice['status'] = 'submitted';
        if (outcome.status === 'error') {
          rejected += 1;
          status = 'rejected';
        } else {
          submitted += 1;
        }
        if (outcome.status === 'filled' && outcome.filledSize && outcome.averagePrice) {
          filled += 1;
          status = 'filled';
          filledSize += Number(outcome.filledSize);
          filledNotional += Number(outcome.filledSize) * Number(outcome.averagePrice);
        }
        schedule.push({
          ...baseRecord,
          status,
          guardrailReasons: [],
        });
        console.log(
          `${label}: mid ${formatPriceDisplay(mid)}  ->  ${options.side} ${size} ${coin} at ${formatPriceDisplay(price)} (${options.tif})  ${describeOutcome(outcome)}`,
        );
      }

      if (!options.plan && i < plan.sizes.length - 1 && options.interval > 0 && !signal.interrupted) {
        await sleep(options.interval * 1000, signal);
      }
    }
  } finally {
    process.off('SIGINT', onInterrupt);
  }

  const remaining = plan.sizes.length - attempted;

  if (options.out) {
    const report: ScheduleReport = {
      generatedAt: new Date(startMs).toISOString(),
      network,
      mode,
      coin,
      side: options.side,
      totalSize: plan.totalSize,
      slices: plan.sizes.length,
      intervalSeconds: options.interval,
      offsetBps: options.offsetBps,
      tif: options.tif,
      reduceOnly: options.reduceOnly,
      guardrails: {
        maxSpreadBps: options.maxSpreadBps ?? null,
        maxSlippageBps: options.maxSlippageBps ?? null,
        maxNotionalUsd: options.maxNotionalUsd ?? null,
      },
      impactPreview: impact,
      summary: {
        planned,
        submitted,
        filled,
        rejected,
        blocked,
        remaining,
      },
      schedule,
    };
    const { format } = writeScheduleExport(options.out, report, options.format);
    console.log(`\nSchedule written to ${options.out} (${format}, ${schedule.length} slice${schedule.length === 1 ? '' : 's'}).`);
  }

  console.log('');
  if (options.live) {
    const avg =
      filledSize > 0
        ? formatPriceDisplay((filledNotional / filledSize).toFixed(6).replace(/0+$/, '').replace(/\.$/, ''))
        : '-';
    console.log(
      `Summary: ${submitted} slice${submitted === 1 ? '' : 's'} accepted, ${rejected} rejected, ${blocked} blocked by guardrails, ${remaining} not submitted. Filled ${filledSize} ${coin}, average fill price ${avg}.`,
    );
    if (rejected > 0 || blocked > 0) {
      process.exitCode = 1;
    }
  } else {
    const blockedPart = blocked > 0 ? `, ${blocked} blocked by guardrails` : '';
    console.log(
      `Summary (${mode}): ${planned} of ${plan.sizes.length} slice${plan.sizes.length === 1 ? '' : 's'} ready${blockedPart}, ${remaining} remaining. No orders were submitted. Add --live to execute.`,
    );
    if (blocked > 0) {
      process.exitCode = 1;
    }
  }
  if (signal.interrupted) {
    process.exitCode = 130;
  }
}
