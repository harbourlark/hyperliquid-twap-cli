import { writeFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { RestClient, SubmitTwapOrderRequest, TwapHistoryEntry, TwapSliceFill } from '@siebly/hyperliquid-api';
import { assertAddress, UsageError, type NativeTwapOptions } from '../args.js';
import { createRestClient, requirePrivateKey } from '../hyperliquid.js';
import { renderTable } from '../table.js';
import { getTwapReport } from './twap-report.js';

type Client = Pick<RestClient, 'getTwapHistory' | 'getUserTwapSliceFillsByTime' | 'getPerpAssetContexts' | 'submitTwapOrder' | 'cancelTwapOrder'>;

export interface NativeTwapRow {
  twapId: number | null;
  started: string;
  coin: string;
  side: 'buy' | 'sell';
  size: number;
  executed: number;
  remaining: number;
  averagePrice: number | null;
  minutes: number;
  status: TwapHistoryEntry['status']['status'];
  detail: string | null;
}

const isActive = (entry: TwapHistoryEntry): boolean =>
  entry.status.status === 'activated' || entry.status.status === 'waitingForTrigger';
const rounded = (n: number): number => Number(n.toFixed(12));

export function latestTwaps(history: TwapHistoryEntry[]): TwapHistoryEntry[] {
  const entries = new Map<string, TwapHistoryEntry>();
  for (const entry of history) {
    const s = entry.state;
    const key = entry.twapId === undefined
      ? [s.user, s.coin, s.timestamp, s.side, s.sz].join(':')
      : String(entry.twapId);
    const previous = entries.get(key);
    if (!previous || entry.time >= previous.time) entries.set(key, entry);
  }
  return [...entries.values()].sort((a, b) => b.state.timestamp - a.state.timestamp);
}

async function loadFills(client: Client, user: string, start: number, end: number): Promise<TwapSliceFill[]> {
  const fills = new Map<string, TwapSliceFill>();
  let cursor = start;
  for (let page = 0; page < 100; page++) {
    const batch = await client.getUserTwapSliceFillsByTime({ user, startTime: cursor, endTime: end });
    for (const item of batch) {
      const f = item.fill;
      if (f.time >= start && f.time <= end) {
        fills.set([item.twapId, f.coin, f.tid, f.oid, f.time].join(':'), item);
      }
    }
    if (batch.length < 2000) return [...fills.values()].sort((a, b) => a.fill.time - b.fill.time);
    const last = Math.max(...batch.map(item => item.fill.time));
    if (last <= cursor) throw new Error('Too many TWAP fills at one timestamp; narrow the time range');
    cursor = last;
    await sleep(250);
  }
  throw new Error('Too many TWAP fill pages; narrow the time range');
}

export async function readNativeTwaps(client: Client, user: string): Promise<NativeTwapRow[]> {
  const entries = latestTwaps(await client.getTwapHistory({ user }));
  const active = entries.filter(e => isActive(e) && e.twapId !== undefined);
  const totals = new Map<number, { size: number; value: number }>();
  // Activation entries may retain their initial zero execution values.
  if (active.length) {
    const start = Math.min(...active.map(e => e.state.timestamp));
    for (const item of await loadFills(client, user, start, Date.now())) {
      const total = totals.get(item.twapId) ?? { size: 0, value: 0 };
      total.size += Number(item.fill.sz);
      total.value += Number(item.fill.sz) * Number(item.fill.px);
      totals.set(item.twapId, total);
    }
  }
  return entries.map(e => {
    const s = e.state;
    const size = Number(s.sz);
    let executed = Number(s.executedSz);
    let value = Number(s.executedNtl);
    const total = e.twapId === undefined ? undefined : totals.get(e.twapId);
    if (isActive(e) && total && total.size > executed) {
      executed = total.size;
      value = total.value;
    }
    return {
      twapId: e.twapId ?? null,
      started: new Date(s.timestamp).toISOString(),
      coin: s.coin,
      side: s.side === 'B' ? 'buy' : 'sell',
      size,
      executed: rounded(executed),
      remaining: rounded(Math.max(0, size - executed)),
      averagePrice: executed > 0 ? Number((value / executed).toPrecision(10)) : null,
      minutes: s.minutes,
      status: e.status.status,
      detail: e.status.status === 'error' ? e.status.description : null,
    };
  });
}

async function resolveCoin(client: Client, input: string): Promise<{ coin: string; decimals: number; mark: number | null }> {
  const split = input.lastIndexOf(':');
  const dex = split < 0 ? '' : input.slice(0, split);
  const meta = await client.getPerpAssetContexts(dex ? { dex } : {});
  const [metadata, contexts] = meta;
  const index = metadata.universe.findIndex(asset => {
    const name = dex && !asset.name.includes(':') ? dex + ':' + asset.name : asset.name;
    return name.toLowerCase() === input.toLowerCase();
  });
  // Allow cancellation even if the market has since been delisted.
  const asset = metadata.universe[index];
  if (!asset) throw new Error('Unknown perpetual "' + input + '"');
  const coin = dex && !asset.name.includes(':') ? dex + ':' + asset.name : asset.name;
  const context = contexts[index];
  if (asset.isDelisted) return { coin, decimals: asset.szDecimals, mark: null };
  return { coin, decimals: asset.szDecimals, mark: context ? Number(context.markPx) : null };
}

type Cell = string | number | boolean | null;

function csv(rows: Record<string, Cell>[]): string {
  const keys = [...new Set(rows.flatMap(row => Object.keys(row)))];
  if (!keys.length) return '';
  const cell = (v: Cell | undefined): string => {
    let text = v === undefined || v === null ? '' : String(v);
    if (typeof v === 'string' && /^[=+@\-\t\r]/.test(text)) text = "'" + text;
    return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
  };
  return [keys, ...rows.map(row => keys.map(k => row[k]))]
    .map(values => values.map(cell).join(',')).join('\n') + '\n';
}

async function printRows(rows: Record<string, Cell>[], options: NativeTwapOptions, columns: string[]): Promise<void> {
  if (options.out) {
    const ext = extname(options.out).toLowerCase();
    const text = ext === '.csv' ? csv(rows)
      : ext === '.jsonl' ? rows.map(row => JSON.stringify(row) + '\n').join('')
      : JSON.stringify(rows, null, 2) + '\n';
    await writeFile(options.out, text);
  }
  if (options.json) {
    console.log(JSON.stringify(rows, null, 2));
    return;
  }
  if (!rows.length) console.log('No native TWAP data found.');
  else console.log(renderTable(columns.map(header => ({ header })), rows.map(row => columns.map(c => String(row[c] ?? '')))));
  if (options.out) console.log('Written to ' + options.out);
}

export async function runNativeTwap(options: NativeTwapOptions): Promise<void> {
  const network = options.testnet ? 'testnet' : 'mainnet';
  const publicClient = createRestClient(options.testnet);
  const address = options.fromFile ? undefined : options.address ?? process.env.HYPERLIQUID_ACCOUNT_ADDRESS?.trim();
  if (address !== undefined) assertAddress(address);
  const matches = (coin: string): boolean =>
    options.coin === undefined || coin.toLowerCase() === options.coin.toLowerCase();

  if (options.action === 'list' || options.action === 'watch') {
    if (!address) throw new UsageError('Provide an account with --address 0x... or set HYPERLIQUID_ACCOUNT_ADDRESS');
    let previous = '';
    for (let i = 0; i < options.samples; i++) {
      let rows = (await readNativeTwaps(publicClient, address)).filter(r =>
        matches(r.coin) && (options.id === undefined || r.twapId === options.id));
      if (options.active) rows = rows.filter(r => r.status === 'activated' || r.status === 'waitingForTrigger');
      if (options.action === 'list') rows = rows.slice(0, options.limit);
      const state = JSON.stringify(rows);
      if (i === 0 || state !== previous) {
        if (options.action === 'watch' && options.json) console.log(state);
        else await printRows(rows.map(r => ({ ...r })), options, ['twapId', 'started', 'coin', 'side', 'size', 'executed', 'remaining', 'averagePrice', 'minutes', 'status']);
        previous = state;
      }
      if (i < options.samples - 1) await sleep(options.interval * 1000);
    }
    return;
  }

  if (options.action === 'fills') {
    if (!address) throw new UsageError('Provide an account with --address 0x... or set HYPERLIQUID_ACCOUNT_ADDRESS');
    const end = Date.now();
    const fills = await loadFills(publicClient, address, end - options.days * 86400000, end);
    const rows = fills
      .filter(f => matches(f.fill.coin) && (options.id === undefined || f.twapId === options.id))
      .map(({ twapId, fill }) => ({
        time: new Date(fill.time).toISOString(),
        twapId,
        coin: fill.coin,
        side: fill.side === 'B' ? 'buy' : 'sell',
        price: Number(fill.px),
        size: Number(fill.sz),
        value: rounded(Number(fill.px) * Number(fill.sz)),
      }));
    await printRows(rows, options, ['time', 'twapId', 'coin', 'side', 'price', 'size', 'value']);
    return;
  }

  if (options.action === 'report') {
    const rows = await getTwapReport(options, options.fromFile ? undefined : address, publicClient,
      (user, start, end) => loadFills(publicClient, user, start, end));
    await printRows(rows.map(r => ({ ...r })), options,
      ['twapId', 'coin', 'side', 'status', 'executedSize', 'completionPercent', 'averagePrice',
       'marketVwap', 'arrivalSlippageBps', 'vwapSlippageBps', 'participationPercent']);
    return;
  }

  if (options.live) requirePrivateKey();
  const signer = (): RestClient => createRestClient(options.testnet, true);

  if (options.action === 'submit') {
    if (!options.coin || !options.side || !options.size) throw new UsageError('COIN, SIDE and SIZE are required');
    const market = await resolveCoin(publicClient, options.coin);
    if (market.mark === null) throw new Error('No active market for ' + market.coin);
    const scaled = Number(options.size) * 10 ** market.decimals;
    if (Math.abs(scaled - Math.round(scaled)) > 1e-7)
      throw new UsageError(market.coin + ' supports ' + market.decimals + ' size decimals');
    const request: SubmitTwapOrderRequest = {
      a: market.coin,
      b: options.side === 'buy',
      s: options.size,
      m: options.minutes,
      r: options.reduceOnly,
      t: options.randomise,
    };
    const details = {
      action: 'submit',
      network,
      coin: market.coin,
      side: options.side,
      size: options.size,
      minutes: options.minutes,
      reduceOnly: options.reduceOnly,
      randomise: options.randomise,
      estimatedValue: Number((Number(options.size) * market.mark).toFixed(4)),
    };
    if (!options.live) {
      printAction({ mode: 'dry-run', ...details }, options.json);
      return;
    }
    const response = await signer().submitTwapOrder(request);
    if (response.status === 'err') throw new Error(response.response);
    const status = response.response.data.status;
    if ('error' in status) throw new Error(status.error);
    printAction({ mode: 'live', ...details, twapId: status.running.twapId }, options.json);
    return;
  }

  if (options.action === 'cancel') {
    if (!address) throw new UsageError('Provide an account with --address 0x... or set HYPERLIQUID_ACCOUNT_ADDRESS');
    const history = latestTwaps(await publicClient.getTwapHistory({ user: address }));
    const entry = history.find(e => e.twapId === options.id);
    if (!entry) throw new Error('TWAP ' + String(options.id) + ' was not found for this account');
    if (!matches(entry.state.coin)) throw new UsageError('TWAP belongs to ' + entry.state.coin);
    if (!isActive(entry)) throw new Error('TWAP ' + String(options.id) + ' is already ' + entry.status.status);
    const market = await resolveCoin(publicClient, entry.state.coin);
    const id = entry.twapId;
    if (id === undefined) throw new Error('TWAP ID is missing');
    const details = { action: 'cancel', network, coin: market.coin, twapId: id };
    if (!options.live) {
      printAction({ mode: 'dry-run', ...details }, options.json);
      return;
    }
    const response = await signer().cancelTwapOrder({ a: market.coin, t: id });
    if (response.status === 'err') throw new Error(response.response);
    const status = response.response.data.status;
    if (status !== 'success') throw new Error(status.error);
    printAction({ mode: 'live', ...details, status }, options.json);
  }
}

function printAction(data: Record<string, Cell>, json: boolean): void {
  if (json) console.log(JSON.stringify(data, null, 2));
  else {
    for (const [key, value] of Object.entries(data)) console.log(key + ': ' + String(value));
    if (data.mode === 'dry-run') console.log('Dry-run: nothing was submitted. Add --live to send this request.');
  }
}
