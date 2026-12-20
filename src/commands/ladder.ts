import type { LadderOptions } from '../args.js';
import { createRestClient, findMarket, loadPerpMarkets, midPriceOf, requirePrivateKey } from '../hyperliquid.js';
import { buildLadder } from '../ladder.js';
import { describeOutcome, readOrderOutcomes, toOrderWire } from '../orders.js';
import { formatPercent, formatPriceDisplay, renderTable } from '../table.js';

export async function runLadder(options: LadderOptions): Promise<void> {
  if (options.live) {
    requirePrivateKey();
  }
  const client = createRestClient(options.testnet, options.live);
  const market = findMarket(await loadPerpMarkets(client), options.coin);
  const coin = market.asset.name;
  const mid = midPriceOf(market);

  const plan = buildLadder({
    coin,
    side: options.side,
    totalSize: options.totalSize,
    from: options.from,
    to: options.to,
    levels: options.levels,
    szDecimals: market.asset.szDecimals,
    midPrice: mid,
    postOnly: options.postOnly,
    reduceOnly: options.reduceOnly,
  });

  const network = options.testnet ? 'testnet' : 'mainnet';
  console.log(
    `${coin} ${plan.side} ladder (${network}), asset index ${market.index}, szDecimals ${market.asset.szDecimals}, mid ${formatPriceDisplay(mid)}`,
  );
  console.log(`Mode: ${options.live ? 'LIVE' : 'dry-run'}   Time in force: ${plan.postOnly ? 'Alo (post-only)' : 'Gtc'}${plan.reduceOnly ? '   Reduce only' : ''}\n`);
  console.log(
    renderTable(
      [
        { header: 'Level', align: 'right' },
        { header: 'Price', align: 'right' },
        { header: 'Size', align: 'right' },
        { header: 'Notional (USD)', align: 'right' },
        { header: 'From mid', align: 'right' },
      ],
      plan.levels.map((level) => [
        String(level.level),
        formatPriceDisplay(level.price),
        level.size,
        Number(level.notional).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
        formatPercent(level.distanceFromMidPct),
      ]),
    ),
  );
  console.log(
    `\nTotal size ${plan.totalSize} ${coin}   Total notional ${Number(plan.totalNotional).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USD   Weighted average entry ${formatPriceDisplay(plan.weightedAveragePrice)}`,
  );

  const wires = plan.levels.map((level) =>
    toOrderWire({
      coin,
      side: plan.side,
      price: level.price,
      size: level.size,
      tif: plan.postOnly ? 'Alo' : 'Gtc',
      reduceOnly: plan.reduceOnly,
    }),
  );

  if (!options.live) {
    console.log('\nDry-run: no orders were submitted. Add --live to submit this ladder.');
    return;
  }

  console.log(`\nSubmitting ${wires.length} limit orders...`);
  const response = await client.submitOrder({ orders: wires, grouping: 'na' });
  const outcomes = readOrderOutcomes(response, wires.length);
  outcomes.forEach((outcome, index) => {
    const level = plan.levels[index];
    console.log(`  Level ${index + 1}: ${level?.size ?? ''} @ ${level?.price ?? ''} ${describeOutcome(outcome)}`);
  });
  const rejected = outcomes.filter((outcome) => outcome.status === 'error').length;
  if (rejected > 0) {
    process.exitCode = 1;
  }
}
