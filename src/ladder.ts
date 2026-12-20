/**
 * Scaled limit order ladder generation.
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
  subtractDecimal,
  truncateToDecimals,
} from './decimal.js';
import { formatPrice, formatSize } from './precision.js';

export type Side = 'buy' | 'sell';

export interface LadderInput {
  coin: string;
  side: Side;
  totalSize: string;
  from: string;
  to: string;
  levels: number;
  szDecimals: number;
  midPrice: string;
  postOnly?: boolean;
  reduceOnly?: boolean;
}

export interface LadderLevel {
  level: number;
  price: string;
  size: string;
  notional: string;
  /** Signed distance from the current mid price, in percent. */
  distanceFromMidPct: number;
}

export interface LadderPlan {
  coin: string;
  side: Side;
  requestedSize: string;
  totalSize: string;
  levels: LadderLevel[];
  weightedAveragePrice: string;
  totalNotional: string;
  midPrice: string;
  postOnly: boolean;
  reduceOnly: boolean;
}

export const MAX_LADDER_LEVELS = 100;

function positiveDecimal(label: string, value: string): Decimal {
  let parsed: Decimal;
  try {
    parsed = parseDecimal(value);
  } catch {
    throw new Error(`${label} must be a number, received "${value}"`);
  }
  if (parsed.units <= 0n) {
    throw new Error(`${label} must be greater than zero, received "${value}"`);
  }
  return parsed;
}

export function buildLadder(input: LadderInput): LadderPlan {
  if (!Number.isInteger(input.levels) || input.levels < 1 || input.levels > MAX_LADDER_LEVELS) {
    throw new Error(`--levels must be an integer between 1 and ${MAX_LADDER_LEVELS}, received ${input.levels}`);
  }
  const from = positiveDecimal('--from', input.from);
  const to = positiveDecimal('--to', input.to);
  const total = positiveDecimal('TOTAL_SIZE', input.totalSize);
  const mid = positiveDecimal('mid price', input.midPrice);
  if (input.levels > 1 && compareDecimal(from, to) === 0) {
    throw new Error('--from and --to must differ when --levels is greater than 1');
  }

  // Split the total size evenly in lot units, giving any remainder to the
  // levels closest to the start price.
  const totalLots = truncateToDecimals(total, input.szDecimals);
  if (compareDecimal(totalLots, total) !== 0) {
    throw new Error(
      `TOTAL_SIZE ${input.totalSize} has more than ${input.szDecimals} decimal places for ${input.coin}`,
    );
  }
  const lots = rescale(totalLots, input.szDecimals).units;
  const n = BigInt(input.levels);
  if (lots < n) {
    throw new Error(
      `TOTAL_SIZE ${decimalToString(totalLots)} is too small for ${input.levels} levels at ${input.szDecimals} size decimals`,
    );
  }
  const baseLots = lots / n;
  const extraLots = lots % n;

  const levels: LadderLevel[] = [];
  const seenPrices = new Set<string>();
  let sizeSum: Decimal = { units: 0n, scale: input.szDecimals };
  let notionalSum: Decimal = { units: 0n, scale: 0 };

  for (let i = 0; i < input.levels; i += 1) {
    let rawPrice: Decimal;
    if (input.levels === 1) {
      rawPrice = from;
    } else {
      const span = subtractDecimal(to, from);
      const step = divideDecimal(multiplyDecimal(span, { units: BigInt(i), scale: 0 }), { units: n - 1n, scale: 0 }, 18);
      rawPrice = addDecimal(from, step);
    }
    const price = formatPrice(rawPrice, input.szDecimals);
    if (seenPrices.has(price)) {
      throw new Error(
        `Levels ${i} and ${i + 1} round to the same price (${price}). Use fewer levels or a wider price range.`,
      );
    }
    seenPrices.add(price);

    const levelLots = baseLots + (BigInt(i) < extraLots ? 1n : 0n);
    const sizeDecimal: Decimal = { units: levelLots, scale: input.szDecimals };
    const size = formatSize(sizeDecimal, input.szDecimals, 'nearest');
    const priceDecimal = parseDecimal(price);
    const notional = multiplyDecimal(priceDecimal, parseDecimal(size));
    sizeSum = addDecimal(sizeSum, parseDecimal(size));
    notionalSum = addDecimal(notionalSum, notional);

    const distance = divideDecimal(subtractDecimal(priceDecimal, mid), mid, 10);
    levels.push({
      level: i + 1,
      price,
      size,
      notional: decimalToString(roundMoney(notional)),
      distanceFromMidPct: Number(decimalToString(multiplyDecimal(distance, { units: 100n, scale: 0 }))),
    });
  }

  const weighted = divideDecimal(notionalSum, sizeSum, 8);
  return {
    coin: input.coin,
    side: input.side,
    requestedSize: input.totalSize,
    totalSize: decimalToString(sizeSum),
    levels,
    weightedAveragePrice: trimFixed(decimalToString(weighted)),
    totalNotional: decimalToString(roundMoney(notionalSum)),
    midPrice: input.midPrice,
    postOnly: input.postOnly ?? false,
    reduceOnly: input.reduceOnly ?? false,
  };
}

function roundMoney(value: Decimal): Decimal {
  const rounded = divideDecimal(value, { units: 1n, scale: 0 }, 2);
  return rounded;
}

function trimFixed(text: string): string {
  return text.includes('.') ? text.replace(/0+$/, '').replace(/\.$/, '') : text;
}
