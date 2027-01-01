import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Candle, GetCandlesRequest, RestClient, TwapHistoryEntry, TwapSliceFill, UserFill } from '@siebly/hyperliquid-api';
import { UsageError, type NativeTwapOptions } from '../args.js';
import { latestTwaps } from './native-twap.js';

type Interval = GetCandlesRequest['interval'];
const intervals: { interval: Interval; ms: number }[] = [
  { interval: '1m', ms: 60000 },
  { interval: '5m', ms: 300000 },
  { interval: '15m', ms: 900000 },
  { interval: '1h', ms: 3600000 },
  { interval: '4h', ms: 14400000 },
  { interval: '1d', ms: 86400000 },
];

export interface TwapReportArchive {
  format: 'hyperliquid-twap-report';
  version: 1;
  network: 'mainnet' | 'testnet';
  address: string;
  generatedAt: string;
  history: TwapHistoryEntry[];
  fills: TwapSliceFill[];
  candles: { twapId: number | null; key: string; interval: Interval; data: Candle[] }[];
}

export interface TwapReportRow {
  twapId: number | null;
  coin: string;
  side: 'buy' | 'sell';
  status: string;
  started: string;
  ended: string;
  durationSeconds: number;
  requestedSize: number;
  executedSize: number;
  completionPercent: number;
  fillCount: number;
  value: number;
  averagePrice: number | null;
  candleInterval: Interval;
  candleCount: number;
  arrivalPrice: number | null;
  marketVwap: number | null;
  marketTwap: number | null;
  arrivalSlippageBps: number | null;
  vwapSlippageBps: number | null;
  twapSlippageBps: number | null;
  marketVolume: number | null;
  participationPercent: number | null;
  makerPercent: number | null;
}

const round = (n: number): number => Number(n.toFixed(8));
const optional = (n: number | null): number | null => n === null ? null : round(n);
export const entryKey = (e: TwapHistoryEntry): string =>
  e.twapId !== undefined ? String(e.twapId) : [e.state.user, e.state.coin, e.state.timestamp, e.state.side, e.state.sz].join(':');

function fillsFor(e: TwapHistoryEntry, fills: TwapSliceFill[]): UserFill[] {
  const unique = new Map<string, UserFill>();
  if (e.twapId === undefined) return [];
  for (const item of fills) {
    const f = item.fill;
    if (item.twapId === e.twapId && f.coin === e.state.coin && f.side === e.state.side) {
      unique.set([f.tid, f.oid, f.time].join(':'), f);
    }
  }
  return [...unique.values()].sort((a, b) => a.time - b.time);
}

export function reportWindow(e: TwapHistoryEntry, fills: TwapSliceFill[], now: number): { start: number; end: number } {
  const own = fillsFor(e, fills);
  const first = own[0];
  const last = own[own.length - 1];
  let start = e.state.timestamp;
  if (e.state.trigger && first) start = Math.max(start, first.time);
  const active = e.status.status === 'activated' || e.status.status === 'waitingForTrigger';
  let end: number;
  if (active) end = now;
  else if (e.time > start) end = e.time;
  else end = start + e.state.minutes * 60000;
  if (last) end = Math.max(end, last.time);
  end = Math.min(end, now);
  return { start, end: Math.max(start, end) };
}

export function selectInterval(start: number, now: number): Interval {
  // Hyperliquid retains the most recent 5,000 candles for each interval.
  for (const item of intervals) {
    if ((now - start) / item.ms < 4800) return item.interval;
  }
  return '1d';
}

export function buildReportRow(e: TwapHistoryEntry, archive: TwapReportArchive): TwapReportRow {
  const own = fillsFor(e, archive.fills);
  const { start, end } = reportWindow(e, archive.fills, Date.parse(archive.generatedAt));
  const series = archive.candles.find(c => c.key === entryKey(e));
  if (!series) throw new Error('Saved report is missing candles for TWAP ' + entryKey(e));
  const candles = [...new Map(series.data.map(c => [c.t, c])).values()]
    .filter(c => c.T >= start && c.t <= end && (end === start || c.t < end))
    .sort((a, b) => a.t - b.t);

  let fillSize = 0;
  let fillValue = 0;
  let makerSize = 0;
  for (const f of own) {
    const size = Number(f.sz);
    fillSize += size;
    fillValue += size * Number(f.px);
    if (!f.crossed) makerSize += size;
  }
  const historySize = Number(e.state.executedSz);
  const useFills = fillSize > 0 && fillSize >= historySize - 1e-10;
  const executed = useFills ? fillSize : Math.max(historySize, fillSize);
  const value = useFills ? fillValue : Number(e.state.executedNtl);
  const average = executed > 0 ? value / executed : null;

  let marketVolume = 0;
  let weightedValue = 0;
  let time = 0;
  let timeValue = 0;
  for (const c of candles) {
    const typical = (Number(c.h) + Number(c.l) + Number(c.c)) / 3;
    const volume = Number(c.v);
    const overlap = Math.max(0, Math.min(end, c.T + 1) - Math.max(start, c.t));
    const duration = Math.max(1, c.T + 1 - c.t);
    const fraction = end === start ? 1 : overlap / duration;
    marketVolume += volume * fraction;
    weightedValue += typical * volume * fraction;
    const weight = end === start ? 1 : overlap;
    time += weight;
    timeValue += typical * weight;
  }
  const arrival = candles[0] ? Number(candles[0].o) : null;
  const vwap = marketVolume > 0 ? weightedValue / marketVolume : null;
  const twap = time > 0 ? timeValue / time : null;
  const side = e.state.side === 'B' ? 'buy' : 'sell';
  const slippage = (benchmark: number | null): number | null => {
    if (average === null || benchmark === null || benchmark <= 0) return null;
    const diff = side === 'buy' ? average - benchmark : benchmark - average;
    return round(diff / benchmark * 10000);
  };
  const requested = Number(e.state.sz);
  return {
    twapId: e.twapId ?? null,
    coin: e.state.coin,
    side,
    status: e.status.status,
    started: new Date(start).toISOString(),
    ended: new Date(end).toISOString(),
    durationSeconds: round((end - start) / 1000),
    requestedSize: requested,
    executedSize: round(executed),
    completionPercent: requested > 0 ? round(executed / requested * 100) : 0,
    fillCount: own.length,
    value: round(value),
    averagePrice: optional(average),
    candleInterval: series.interval,
    candleCount: candles.length,
    arrivalPrice: arrival,
    marketVwap: optional(vwap),
    marketTwap: optional(twap),
    arrivalSlippageBps: slippage(arrival),
    vwapSlippageBps: slippage(vwap),
    twapSlippageBps: slippage(twap),
    marketVolume: candles.length ? round(marketVolume) : null,
    participationPercent: marketVolume > 0 ? round(executed / marketVolume * 100) : null,
    makerPercent: fillSize > 0 ? round(makerSize / fillSize * 100) : null,
  };
}

type ReportClient = Pick<RestClient, 'getTwapHistory' | 'getCandles'>;
type FillLoader = (user: string, start: number, end: number) => Promise<TwapSliceFill[]>;

function matches(e: TwapHistoryEntry, options: NativeTwapOptions): boolean {
  return (options.id === undefined || e.twapId === options.id) &&
    (options.coin === undefined || e.state.coin.toLowerCase() === options.coin.toLowerCase());
}

const object = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
function numeric(v: unknown): boolean {
  return (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '')) &&
    Number.isFinite(Number(v)) && Number(v) >= 0;
}
function timestamp(v: unknown): boolean {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 8640000000000000;
}

export async function readReportArchive(file: string): Promise<TwapReportArchive> {
  let data: unknown;
  try {
    data = JSON.parse(await readFile(file, 'utf8')) as unknown;
  } catch (error) {
    throw new UsageError('Cannot read report archive ' + file + ': ' + (error instanceof Error ? error.message : String(error)));
  }
  const bad = (): never => { throw new UsageError('Invalid TWAP report archive: ' + file); };
  if (!object(data) || data.format !== 'hyperliquid-twap-report' || data.version !== 1 ||
      (data.network !== 'mainnet' && data.network !== 'testnet') || typeof data.address !== 'string' ||
      typeof data.generatedAt !== 'string' || !Number.isFinite(Date.parse(data.generatedAt)) ||
      !Array.isArray(data.history) || !Array.isArray(data.fills) || !Array.isArray(data.candles)) return bad();
  for (const e of data.history) {
    if (!object(e) || !object(e.state) || !object(e.status) || !timestamp(e.time) ||
        (e.twapId !== undefined && !timestamp(e.twapId))) return bad();
    const s = e.state;
    if (typeof s.coin !== 'string' || (s.side !== 'A' && s.side !== 'B') || !timestamp(s.timestamp) ||
        typeof e.status.status !== 'string' ||
        ![s.sz, s.executedSz, s.executedNtl, s.minutes].every(numeric)) return bad();
  }
  for (const item of data.fills) {
    if (!object(item) || !timestamp(item.twapId) || !object(item.fill)) return bad();
    const f = item.fill;
    if (typeof f.coin !== 'string' || (f.side !== 'A' && f.side !== 'B') || !timestamp(f.time) ||
        !numeric(f.px) || !numeric(f.sz) || typeof f.crossed !== 'boolean') return bad();
  }
  for (const series of data.candles) {
    if (!object(series) || typeof series.key !== 'string' ||
        !intervals.some(i => i.interval === series.interval) || !Array.isArray(series.data)) return bad();
    for (const c of series.data) {
      if (!object(c) || !timestamp(c.t) || !timestamp(c.T) ||
          ![c.o, c.h, c.l, c.c, c.v].every(numeric)) return bad();
    }
  }
  return data as unknown as TwapReportArchive;
}

export async function getTwapReport(
  options: NativeTwapOptions,
  address: string | undefined,
  client: ReportClient,
  loadFills: FillLoader,
  now = Date.now(),
): Promise<TwapReportRow[]> {
  if (options.fromFile && options.out && resolve(options.fromFile) === resolve(options.out))
    throw new UsageError('--out must not overwrite the input report archive');
  if (options.save && options.out && resolve(options.save) === resolve(options.out))
    throw new UsageError('--save and --out must use different files');
  if (options.fromFile) {
    const archive = await readReportArchive(options.fromFile);
    return archive.history.filter(e => matches(e, options)).slice(0, options.limit)
      .map(e => buildReportRow(e, archive));
  }
  if (!address) throw new UsageError('Provide an account with --address 0x... or set HYPERLIQUID_ACCOUNT_ADDRESS, or use --from-file');
  const history = latestTwaps(await client.getTwapHistory({ user: address }));
  const since = now - options.days * 86400000;
  const selected = history.filter(e => matches(e, options) && (
    options.id !== undefined || e.state.timestamp >= since || e.time >= since ||
    e.status.status === 'activated'
  )).slice(0, options.limit);
  if (options.id !== undefined && !selected.length)
    throw new UsageError('TWAP ' + String(options.id) + ' was not found for this account and filter');
  const ids = new Set(selected.flatMap(e => e.twapId === undefined ? [] : [e.twapId]));
  const fills = ids.size
    ? (await loadFills(address, Math.min(...selected.map(e => e.state.timestamp)), now)).filter(f => ids.has(f.twapId))
    : [];
  const archive: TwapReportArchive = {
    format: 'hyperliquid-twap-report',
    version: 1,
    network: options.testnet ? 'testnet' : 'mainnet',
    address,
    generatedAt: new Date(now).toISOString(),
    history: selected,
    fills,
    candles: [],
  };
  for (const [index, e] of selected.entries()) {
    const { start, end } = reportWindow(e, fills, now);
    const interval = selectInterval(start, now);
    const step = intervals.find(i => i.interval === interval)?.ms ?? 60000;
    const data = e.status.status === 'waitingForTrigger' && !fillsFor(e, fills).length
      ? []
      : await client.getCandles({
          coin: e.state.coin,
          interval,
          startTime: Math.floor(start / step) * step,
          endTime: end,
        });
    archive.candles.push({ twapId: e.twapId ?? null, key: entryKey(e), interval, data });
    if (index < selected.length - 1) await sleep(100);
  }
  const rows = selected.map(e => buildReportRow(e, archive));
  if (options.save) {
    await writeFile(options.save, JSON.stringify(archive, null, 2) + '\n');
    console.error('Saved report data to ' + options.save);
  }
  return rows;
}
