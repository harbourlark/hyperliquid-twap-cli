/**
 * Live L2 order book impact, slippage preview and execution guardrails for TWAP planning.
 */
import type { OrderBookLevel, OrderBookResponse } from '@siebly/hyperliquid-api';
import { formatPriceDisplay, renderTable } from './table.js';

export type OrderSide = 'buy' | 'sell';

export interface OrderBookSummary {
  time: number;
  bestBid: number;
  bestAsk: number;
  mid: number;
  spreadUsd: number;
  spreadBps: number;
  bidLevels: number;
  askLevels: number;
  availableSideSize: number;
  availableSideNotionalUsd: number;
}

export interface FillEstimate {
  requestedSize: number;
  filledSize: number;
  unfilledSize: number;
  covered: boolean;
  vwap: number;
  notionalUsd: number;
  slippageBps: number;
  worstPrice: number;
  levelsConsumed: number;
}

export interface TwapAggregateEstimate {
  totalRequestedSize: number;
  totalFilledSize: number;
  allSlicesCovered: boolean;
  averageVwap: number;
  averageSlippageBps: number;
  worstSliceSlippageBps: number;
  totalNotionalUsd: number;
}

export interface TwapImpactComparison {
  side: OrderSide;
  totalSize: number;
  slices: number;
  book: OrderBookSummary;
  lumpSum: FillEstimate;
  firstSlice: FillEstimate;
  twap: TwapAggregateEstimate;
  estimatedSavingsUsd: number;
  estimatedSavingsBps: number;
  savingsLowerBound: boolean;
}

export interface GuardrailConfig {
  maxSpreadBps?: number;
  maxSlippageBps?: number;
  maxNotionalUsd?: number;
}

export interface GuardrailResult {
  passed: boolean;
  reasons: string[];
}

const EPSILON = 1e-12;

export function summariseOrderBook(book: OrderBookResponse, side: OrderSide): OrderBookSummary {
  const bids = book.levels[0];
  const asks = book.levels[1];
  const bestBidLevel = bids[0];
  const bestAskLevel = asks[0];
  if (!bestBidLevel || !bestAskLevel) {
    throw new Error(`Order book for ${book.coin} is missing bids or asks`);
  }
  const bestBid = Number(bestBidLevel.px);
  const bestAsk = Number(bestAskLevel.px);
  if (!Number.isFinite(bestBid) || !Number.isFinite(bestAsk) || bestBid <= 0 || bestAsk <= 0) {
    throw new Error(`Order book for ${book.coin} contains invalid top-of-book prices`);
  }
  const mid = (bestBid + bestAsk) / 2;
  const spreadUsd = Math.max(0, bestAsk - bestBid);
  const spreadBps = mid > 0 ? (spreadUsd / mid) * 10000 : 0;

  const sideLevels: readonly OrderBookLevel[] = side === 'buy' ? asks : bids;
  let availableSideSize = 0;
  let availableSideNotionalUsd = 0;
  for (const level of sideLevels) {
    const px = Number(level.px);
    const sz = Number(level.sz);
    if (Number.isFinite(px) && Number.isFinite(sz) && px > 0 && sz > 0) {
      availableSideSize += sz;
      availableSideNotionalUsd += px * sz;
    }
  }

  return {
    time: book.time,
    bestBid,
    bestAsk,
    mid,
    spreadUsd,
    spreadBps,
    bidLevels: bids.length,
    askLevels: asks.length,
    availableSideSize,
    availableSideNotionalUsd,
  };
}

/**
 * Walks the visible L2 levels on the aggressive side (asks for buy, bids for sell)
 * to estimate VWAP, notional value and adverse slippage relative to mid price.
 */
export function estimateBookFill(book: OrderBookResponse, side: OrderSide, size: number): FillEstimate {
  if (!Number.isFinite(size) || size <= 0) {
    throw new Error(`Fill size must be a positive number, received ${size}`);
  }
  const summary = summariseOrderBook(book, side);
  const levels: readonly OrderBookLevel[] = side === 'buy' ? book.levels[1] : book.levels[0];

  let remaining = size;
  let filledSize = 0;
  let notionalUsd = 0;
  let worstPrice = side === 'buy' ? summary.bestAsk : summary.bestBid;
  let levelsConsumed = 0;

  for (const level of levels) {
    if (remaining <= EPSILON) {
      break;
    }
    const px = Number(level.px);
    const sz = Number(level.sz);
    if (!Number.isFinite(px) || !Number.isFinite(sz) || px <= 0 || sz <= 0) {
      continue;
    }
    const take = Math.min(remaining, sz);
    filledSize += take;
    notionalUsd += take * px;
    remaining -= take;
    worstPrice = px;
    levelsConsumed += 1;
  }

  const unfilledSize = remaining > EPSILON ? remaining : 0;
  const covered = unfilledSize === 0;
  const vwap = filledSize > 0 ? notionalUsd / filledSize : summary.mid;
  const rawSlippageBps =
    summary.mid > 0
      ? side === 'buy'
        ? ((vwap - summary.mid) / summary.mid) * 10000
        : ((summary.mid - vwap) / summary.mid) * 10000
      : 0;
  const slippageBps = Math.max(0, rawSlippageBps);

  return {
    requestedSize: size,
    filledSize,
    unfilledSize,
    covered,
    vwap,
    notionalUsd,
    slippageBps,
    worstPrice,
    levelsConsumed,
  };
}

/**
 * Compares a single lump-sum market order against a sliced TWAP schedule using
 * the current L2 order book snapshot (assuming the book replenishes between slices).
 */
export function compareLumpSumVsTwap(
  book: OrderBookResponse,
  side: OrderSide,
  sliceSizes: readonly string[],
): TwapImpactComparison {
  if (sliceSizes.length === 0) {
    throw new Error('At least one slice is required for impact comparison');
  }
  const numericSizes = sliceSizes.map((s) => Number(s));
  const totalSize = numericSizes.reduce((acc, n) => acc + n, 0);
  const summary = summariseOrderBook(book, side);
  const lumpSum = estimateBookFill(book, side, totalSize);

  const sliceFills = numericSizes.map((sz) => estimateBookFill(book, side, sz));
  const firstSlice = sliceFills[0]!;
  let totalFilledSize = 0;
  let totalNotionalUsd = 0;
  let allSlicesCovered = true;
  let worstSliceSlippageBps = 0;

  for (const fill of sliceFills) {
    totalFilledSize += fill.filledSize;
    totalNotionalUsd += fill.notionalUsd;
    if (!fill.covered) {
      allSlicesCovered = false;
    }
    if (fill.slippageBps > worstSliceSlippageBps) {
      worstSliceSlippageBps = fill.slippageBps;
    }
  }

  const averageVwap = totalFilledSize > 0 ? totalNotionalUsd / totalFilledSize : summary.mid;
  const rawAvgSlippage =
    summary.mid > 0
      ? side === 'buy'
        ? ((averageVwap - summary.mid) / summary.mid) * 10000
        : ((summary.mid - averageVwap) / summary.mid) * 10000
      : 0;
  const averageSlippageBps = Math.max(0, rawAvgSlippage);

  const estimatedSavingsBps = Math.max(0, lumpSum.slippageBps - averageSlippageBps);
  // Compute savings over the full requested size using the slippage differential.
  const estimatedSavingsUsd = Math.max(0, (estimatedSavingsBps / 10000) * summary.mid * totalSize);
  const savingsLowerBound = !lumpSum.covered;

  return {
    side,
    totalSize,
    slices: sliceSizes.length,
    book: summary,
    lumpSum,
    firstSlice,
    twap: {
      totalRequestedSize: totalSize,
      totalFilledSize,
      allSlicesCovered,
      averageVwap,
      averageSlippageBps,
      worstSliceSlippageBps,
      totalNotionalUsd,
    },
    estimatedSavingsUsd,
    estimatedSavingsBps,
    savingsLowerBound,
  };
}

export function evaluateSliceGuardrails(params: {
  spreadBps: number;
  fill: FillEstimate;
  guardrails: GuardrailConfig;
}): GuardrailResult {
  const { spreadBps, fill, guardrails } = params;
  const reasons: string[] = [];

  if (guardrails.maxSpreadBps !== undefined && spreadBps > guardrails.maxSpreadBps) {
    reasons.push(`spread ${spreadBps.toFixed(2)} bps > max ${guardrails.maxSpreadBps.toFixed(2)} bps`);
  }

  if (guardrails.maxSlippageBps !== undefined) {
    if (!fill.covered) {
      reasons.push(
        `insufficient L2 depth (${trimNumber(fill.filledSize)} of ${trimNumber(fill.requestedSize)} covered)`,
      );
    } else if (fill.slippageBps > guardrails.maxSlippageBps) {
      reasons.push(`slippage ${fill.slippageBps.toFixed(2)} bps > max ${guardrails.maxSlippageBps.toFixed(2)} bps`);
    }
  }

  if (guardrails.maxNotionalUsd !== undefined && fill.notionalUsd > guardrails.maxNotionalUsd) {
    reasons.push(`slice notional $${formatUsd(fill.notionalUsd)} > max $${formatUsd(guardrails.maxNotionalUsd)}`);
  }

  return {
    passed: reasons.length === 0,
    reasons,
  };
}

export function hasGuardrails(guardrails: GuardrailConfig): boolean {
  return (
    guardrails.maxSpreadBps !== undefined ||
    guardrails.maxSlippageBps !== undefined ||
    guardrails.maxNotionalUsd !== undefined
  );
}

export function formatGuardrailsSummary(guardrails: GuardrailConfig): string {
  const parts: string[] = [];
  if (guardrails.maxSpreadBps !== undefined) {
    parts.push(`max spread ${guardrails.maxSpreadBps.toFixed(2)} bps`);
  }
  if (guardrails.maxSlippageBps !== undefined) {
    parts.push(`max slippage ${guardrails.maxSlippageBps.toFixed(2)} bps`);
  }
  if (guardrails.maxNotionalUsd !== undefined) {
    parts.push(`max slice notional $${formatUsd(guardrails.maxNotionalUsd)}`);
  }
  return parts.join(', ');
}

function trimNumber(value: number): string {
  return value.toFixed(6).replace(/0+$/, '').replace(/\.$/, '');
}

function formatUsd(value: number): string {
  return value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatVwap(value: number): string {
  return formatPriceDisplay(trimNumber(value));
}

export function renderImpactPreview(comparison: TwapImpactComparison, coin: string): string {
  const { book, lumpSum, twap, slices, estimatedSavingsUsd, estimatedSavingsBps, savingsLowerBound } = comparison;
  const sideLabel = comparison.side === 'buy' ? 'asks' : 'bids';
  const depthLevels = comparison.side === 'buy' ? book.askLevels : book.bidLevels;

  const lumpDepth = lumpSum.covered
    ? `${lumpSum.levelsConsumed}/${depthLevels} levels`
    : `partial (${((lumpSum.filledSize / lumpSum.requestedSize) * 100).toFixed(1)}% of size)`;
  const twapDepth = twap.allSlicesCovered
    ? `${comparison.firstSlice.levelsConsumed}/${depthLevels} levels/slice`
    : 'partial (book thin)';

  const table = renderTable(
    [
      { header: 'Strategy' },
      { header: 'Est. VWAP', align: 'right' },
      { header: 'Slippage (bps)', align: 'right' },
      { header: 'Est. notional (USD)', align: 'right' },
      { header: 'L2 depth' },
    ],
    [
      [
        'Single market order',
        formatVwap(lumpSum.vwap) + (lumpSum.covered ? '' : '*'),
        lumpSum.slippageBps.toFixed(2) + (lumpSum.covered ? '' : '+'),
        formatUsd(lumpSum.notionalUsd),
        lumpDepth,
      ],
      [
        `TWAP (${slices} slice${slices === 1 ? '' : 's'})`,
        formatVwap(twap.averageVwap) + (twap.allSlicesCovered ? '' : '*'),
        twap.averageSlippageBps.toFixed(2) + (twap.allSlicesCovered ? '' : '+'),
        formatUsd(twap.totalNotionalUsd),
        twapDepth,
      ],
    ],
  );

  const lines: string[] = [
    `L2 impact preview (${coin} ${sideLabel}: ${trimNumber(book.availableSideSize)} ${coin} / $${formatUsd(book.availableSideNotionalUsd)} across ${depthLevels} levels, mid ${formatVwap(book.mid)}, spread ${book.spreadBps.toFixed(2)} bps):`,
    table,
  ];

  if (savingsLowerBound) {
    lines.push(
      `Estimated savings from slicing: at least $${formatUsd(estimatedSavingsUsd)} (${estimatedSavingsBps.toFixed(2)}+ bps; single order exceeds visible ${depthLevels}-level L2 depth).`,
    );
  } else {
    lines.push(
      `Estimated savings from slicing: $${formatUsd(estimatedSavingsUsd)} (${estimatedSavingsBps.toFixed(2)} bps vs single market order, assuming book replenishment).`,
    );
  }

  return lines.join('\n');
}
