import type { MarketsOptions } from '../args.js';
import { createRestClient, loadHip3Markets, loadPerpMarkets } from '../hyperliquid.js';
import { formatCompactUsd, formatPercent, formatPriceDisplay, renderTable } from '../table.js';

const HOURS_PER_YEAR = 24 * 365;

export interface MarketRow {
  coin: string;
  midPrice: string | null;
  markPrice: string;
  volume24hUsd: number;
  openInterest: number;
  openInterestUsd: number;
  fundingHourly: number;
  fundingAnnualisedPct: number;
  maxLeverage: number;
}

export async function runMarkets(options: MarketsOptions): Promise<void> {
  const client = createRestClient(options.testnet);
  const markets = options.dex ? await loadHip3Markets(client, options.dex) : await loadPerpMarkets(client);

  const rows: MarketRow[] = markets.map(({ asset, context }) => {
    const mid = context.midPx ?? context.markPx;
    const openInterest = Number(context.openInterest);
    const fundingHourly = Number(context.funding);
    return {
      coin: asset.name,
      midPrice: context.midPx,
      markPrice: context.markPx,
      volume24hUsd: Number(context.dayNtlVlm),
      openInterest,
      openInterestUsd: openInterest * Number(mid),
      fundingHourly,
      fundingAnnualisedPct: fundingHourly * HOURS_PER_YEAR * 100,
      maxLeverage: asset.maxLeverage,
    };
  });

  const sorters: Record<MarketsOptions['sort'], (a: MarketRow, b: MarketRow) => number> = {
    volume: (a, b) => b.volume24hUsd - a.volume24hUsd,
    funding: (a, b) => b.fundingAnnualisedPct - a.fundingAnnualisedPct,
    oi: (a, b) => b.openInterestUsd - a.openInterestUsd,
  };
  rows.sort(sorters[options.sort]);
  const top = rows.slice(0, options.top);

  if (options.json) {
    console.log(JSON.stringify({ network: options.testnet ? 'testnet' : 'mainnet', ...(options.dex ? { dex: options.dex } : {}), sort: options.sort, markets: top }, null, 2));
    return;
  }

  console.log(
    `Hyperliquid ${options.dex ? 'HIP-3 (' + options.dex + ') ' : ''}perpetuals (${options.testnet ? 'testnet' : 'mainnet'}), top ${top.length} of ${rows.length} by ${options.sort}\n`,
  );
  console.log(
    renderTable(
      [
        { header: '#', align: 'right' },
        { header: 'Coin' },
        { header: 'Mid price', align: 'right' },
        { header: '24h volume (USD)', align: 'right' },
        { header: 'Open interest', align: 'right' },
        { header: 'OI (USD)', align: 'right' },
        { header: 'Funding (ann.)', align: 'right' },
        { header: 'Max lev.', align: 'right' },
      ],
      top.map((row, index) => [
        String(index + 1),
        row.coin,
        formatPriceDisplay(row.midPrice ?? row.markPrice),
        formatCompactUsd(row.volume24hUsd),
        row.openInterest.toLocaleString('en-US', { maximumFractionDigits: 2 }),
        formatCompactUsd(row.openInterestUsd),
        formatPercent(row.fundingAnnualisedPct),
        `${row.maxLeverage}x`,
      ]),
    ),
  );
}
