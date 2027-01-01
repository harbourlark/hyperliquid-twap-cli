import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Candle, TwapHistoryEntry, TwapSliceFill, UserFill } from '@siebly/hyperliquid-api';
import { parseCliArgs, type NativeTwapOptions } from '../src/args.js';
import { getTwapReport, selectInterval } from '../src/commands/twap-report.js';

const user = '0x0000000000000000000000000000000000000001';
const start = 1200000;
function options(...args: string[]): NativeTwapOptions {
  const parsed = parseCliArgs(['native-twap', 'report', ...args]);
  if (parsed.command !== 'native-twap') throw new Error('Expected native TWAP command');
  return parsed;
}
function history(id: number, side: 'A' | 'B', coin = 'ETH'): TwapHistoryEntry {
  return {
    twapId: id, time: start + 120000, status: { status: 'finished' },
    state: {
      coin, executedNtl: '0', executedSz: '0', minutes: 5, randomize: false,
      reduceOnly: false, side, sz: '4', timestamp: start + (id === 1 ? 0 : 1), user,
    },
  };
}
function fill(id: number, tid: number, side: 'A' | 'B', px: string, sz: string, crossed: boolean): TwapSliceFill {
  const f: UserFill = {
    closedPnl: '0', coin: 'ETH', dir: 'Open Long', crossed, fee: '0', feeToken: 'USDC',
    hash: '0x0', oid: tid, px, side, startPosition: '0', sz,
    time: start + tid * 1000, tid,
  };
  return { twapId: id, fill: f };
}
function candle(index: number, price: number, volume: number): Candle {
  return {
    t: start + index * 60000, T: start + (index + 1) * 60000 - 1,
    i: '1m', s: 'ETH', o: String(price), c: String(price), h: String(price),
    l: String(price), v: String(volume), n: 10,
  };
}

test('TWAP execution reports compare buys and sells with market benchmarks and support offline exports', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'twap-report-'));
  try {
    const archive = join(dir, 'archive.json');
    const buy = fill(1, 1, 'B', '100', '1', true);
    const client = {
      getTwapHistory: async () => [history(1, 'B'), history(2, 'A'), history(3, 'B', 'xyz:XYZ100')],
      getCandles: async (request: { coin: string }) =>
        request.coin === 'ETH' ? [candle(0, 100, 10), candle(1, 102, 30), candle(2, 200, 100)] : [],
    };
    const rows = await getTwapReport(options('--save', archive), user, client, async () => [
      buy, buy, fill(1, 2, 'B', '103', '3', false), fill(2, 3, 'A', '99', '2', true),
    ], start + 180000);
    const b = rows.find(r => r.twapId === 1);
    const s = rows.find(r => r.twapId === 2);
    assert.ok(b && s);
    assert.equal(b.fillCount, 2);
    assert.equal(b.averagePrice, 102.25);
    assert.equal(b.marketVwap, 101.5);
    assert.equal(b.marketTwap, 101);
    assert.equal(b.arrivalSlippageBps, 225);
    assert.equal(b.completionPercent, 100);
    assert.equal(b.participationPercent, 10);
    assert.equal(b.makerPercent, 75);
    assert.equal(s.arrivalSlippageBps, 100);
    assert.equal(s.completionPercent, 50);
    const missing = rows.find(r => r.twapId === 3);
    assert.equal(missing?.averagePrice, null);
    assert.equal(missing?.marketVwap, null);

    const unexpected = async (): Promise<never> => { throw new Error('Unexpected network request'); };
    const offline = { getTwapHistory: unexpected, getCandles: unexpected };
    assert.deepEqual(await getTwapReport(options('--from-file', archive, '--coin', 'eth', '--id', '1'), undefined, offline, unexpected), [b]);
    await assert.rejects(getTwapReport(options('--from-file', archive, '--out', archive), undefined, offline, unexpected), /must not overwrite/);
    const invalid = join(dir, 'invalid.json');
    await writeFile(invalid, '{"format":"other"}');
    await assert.rejects(getTwapReport(options('--from-file', invalid), undefined, offline, unexpected), /Invalid TWAP report archive/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('TWAP report arguments are read-only and candle intervals adapt to older orders', () => {
  assert.throws(() => options('--live'));
  assert.throws(() => options('--from-file', 'a.json', '--days', '2'));
  assert.throws(() => options('--from-file', 'a.json', '--save', 'b.json'));
  assert.throws(() => options('--save', 'a.csv'));
  assert.equal(selectInterval(0, 3600000), '1m');
  assert.equal(selectInterval(0, 7 * 86400000), '5m');
  assert.equal(selectInterval(0, 365 * 86400000), '4h');
});
