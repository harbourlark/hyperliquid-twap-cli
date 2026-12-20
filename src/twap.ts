/**
 * TWAP slice planning and offset pricing.
 */
import {
  type Decimal,
  addDecimal,
  compareDecimal,
  decimalToString,
  divideDecimal,
  multiplyDecimal,
  parseDecimal,
  rescale,
  truncateToDecimals,
} from './decimal.js';
import { formatPrice, formatSize } from './precision.js';
import type { Side } from './ladder.js';

export interface SliceSizes {
  /** Canonical size for each slice. */
  sizes: string[];
  /** Sum of slice sizes after lot rounding. */
  totalSize: string;
}

/**
 * Splits TOTAL_SIZE into `slices` parts in whole lots (10^-szDecimals).
 * Any remainder lots are handed to the earliest slices, and the final slice
 * absorbs whatever is left so the slices always add up to the rounded total.
 */
export function planSliceSizes(totalSize: string, slices: number, szDecimals: number): SliceSizes {
  if (!Number.isInteger(slices) || slices < 1) {
    throw new Error(`--slices must be a positive integer, received ${slices}`);
  }
  let total: Decimal;
  try {
    total = parseDecimal(totalSize);
  } catch {
    throw new Error(`TOTAL_SIZE must be a number, received "${totalSize}"`);
  }
  if (total.units <= 0n) {
    throw new Error(`TOTAL_SIZE must be greater than zero, received "${totalSize}"`);
  }
  const rounded = truncateToDecimals(total, szDecimals);
  if (compareDecimal(rounded, total) !== 0) {
    throw new Error(`TOTAL_SIZE ${totalSize} has more than ${szDecimals} decimal places`);
  }
  const lots = rescale(rounded, szDecimals).units;
  const n = BigInt(slices);
  if (lots < n) {
    throw new Error(`TOTAL_SIZE ${totalSize} is too small for ${slices} slices at ${szDecimals} size decimals`);
  }
  const base = lots / n;
  const extra = lots % n;
  const sizes: string[] = [];
  for (let i = 0n; i < n; i += 1n) {
    const sliceLots = base + (i < extra ? 1n : 0n);
    sizes.push(formatSize({ units: sliceLots, scale: szDecimals }, szDecimals, 'nearest'));
  }
  return { sizes, totalSize: decimalToString(rounded) };
}

/**
 * Limit price for a slice: the live mid moved by `offsetBps` basis points in
 * the aggressive direction (above mid for buys, below mid for sells).
 * A negative offset places the slice passively.
 */
export function offsetPrice(midPrice: string, side: Side, offsetBps: number, szDecimals: number): string {
  if (!Number.isFinite(offsetBps)) {
    throw new Error(`--offset-bps must be a number, received ${offsetBps}`);
  }
  const mid = parseDecimal(midPrice);
  if (mid.units <= 0n) {
    throw new Error(`Mid price must be greater than zero, received ${midPrice}`);
  }
  const bps = parseDecimal(offsetBps.toString());
  const fraction = divideDecimal(bps, { units: 10000n, scale: 0 }, 18);
  const adjustment = multiplyDecimal(mid, fraction);
  const raw = side === 'buy' ? addDecimal(mid, adjustment) : addDecimal(mid, negate(adjustment));
  if (raw.units <= 0n) {
    throw new Error(`Offset of ${offsetBps} bps produces a non-positive price`);
  }
  // Round away from the mid on the passive side? Nearest keeps the offset faithful.
  return formatPrice(raw, szDecimals);
}

function negate(value: Decimal): Decimal {
  return { units: -value.units, scale: value.scale };
}
