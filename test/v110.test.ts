import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { OrderBookResponse } from '@siebly/hyperliquid-api';
import { parseCliArgs, UsageError } from '../src/args.js';
import {
  compareLumpSumVsTwap,
  estimateBookFill,
  evaluateSliceGuardrails,
  formatGuardrailsSummary,
  hasGuardrails,
  renderImpactPreview,
  summariseOrderBook,
} from '../src/impact.js';
import {
  escapeCsvCell,
  resolveExportFormat,
  serialiseScheduleCsv,
  serialiseScheduleJson,
  serialiseScheduleJsonl,
  writeScheduleExport,
  type ScheduleReport,
  type ScheduledSlice,
} from '../src/schedule.js';

function makeBook(overrides?: Partial<OrderBookResponse>): OrderBookResponse {
  return {
    coin: 'ETH',
    time: 1766390000000,
    levels: [
      // Bids (descending)
      [
        { px: '2000', sz: '10', n: 4 },
        { px: '1998', sz: '20', n: 6 },
        { px: '1995', sz: '50', n: 9 },
      ],
      // Asks (ascending)
      [
        { px: '2002', sz: '10', n: 3 },
        { px: '2005', sz: '20', n: 5 },
        { px: '2010', sz: '50', n: 8 },
      ],
    ],
    ...overrides,
  };
}

describe('L2 order book impact and slippage math', () => {
  it('summarises top of book spread and available side depth', () => {
    const book = makeBook();
    const buySummary = summariseOrderBook(book, 'buy');
    assert.equal(buySummary.bestBid, 2000);
    assert.equal(buySummary.bestAsk, 2002);
    assert.equal(buySummary.mid, 2001);
    assert.equal(buySummary.spreadUsd, 2);
    assert.ok(Math.abs(buySummary.spreadBps - (2 / 2001) * 10000) < 1e-9);
    assert.equal(buySummary.availableSideSize, 80);
    assert.equal(buySummary.askLevels, 3);
  });

  it('walks multiple ask levels for a buy fill and calculates exact VWAP and slippage', () => {
    const book = makeBook();
    // Buy 25 ETH: 10 @ 2002 + 15 @ 2005 = 20020 + 30075 = 50095 -> VWAP = 2003.8
    const fill = estimateBookFill(book, 'buy', 25);
    assert.equal(fill.covered, true);
    assert.equal(fill.filledSize, 25);
    assert.equal(fill.unfilledSize, 0);
    assert.equal(fill.levelsConsumed, 2);
    assert.equal(fill.worstPrice, 2005);
    assert.ok(Math.abs(fill.vwap - 2003.8) < 1e-9);
    assert.ok(Math.abs(fill.notionalUsd - 50095) < 1e-9);
    const expectedSlip = ((2003.8 - 2001) / 2001) * 10000;
    assert.ok(Math.abs(fill.slippageBps - expectedSlip) < 1e-9);
  });

  it('walks multiple bid levels for a sell fill and calculates exact VWAP and slippage', () => {
    const book = makeBook();
    // Sell 30 ETH: 10 @ 2000 + 20 @ 1998 = 20000 + 39960 = 59960 -> VWAP = 1998.6666...
    const fill = estimateBookFill(book, 'sell', 30);
    assert.equal(fill.covered, true);
    assert.equal(fill.levelsConsumed, 2);
    assert.equal(fill.worstPrice, 1998);
    assert.ok(Math.abs(fill.vwap - 59960 / 30) < 1e-9);
    const expectedSlip = ((2001 - 59960 / 30) / 2001) * 10000;
    assert.ok(Math.abs(fill.slippageBps - expectedSlip) < 1e-9);
  });

  it('marks partial coverage when requested size exceeds visible L2 depth', () => {
    const book = makeBook();
    const fill = estimateBookFill(book, 'buy', 120);
    assert.equal(fill.covered, false);
    assert.equal(fill.filledSize, 80);
    assert.equal(fill.unfilledSize, 40);
    assert.equal(fill.levelsConsumed, 3);
  });
});

describe('lump-sum vs TWAP savings math', () => {
  it('computes positive USD and bps savings when slicing avoids deeper levels (buy)', () => {
    const book = makeBook();
    // Total 50 ETH: lump sum hits 10@2002 + 20@2005 + 20@2010 = 100,320 (VWAP 2006.4)
    // 5 slices of 10 ETH each hit 10@2002 (VWAP 2002.0, total 100,100)
    // Savings = 50 * (2006.4 - 2002.0) = $220.00
    const cmp = compareLumpSumVsTwap(book, 'buy', ['10', '10', '10', '10', '10']);
    assert.equal(cmp.lumpSum.covered, true);
    assert.equal(cmp.twap.allSlicesCovered, true);
    assert.equal(cmp.savingsLowerBound, false);
    assert.ok(Math.abs(cmp.lumpSum.vwap - 2006.4) < 1e-9);
    assert.ok(Math.abs(cmp.twap.averageVwap - 2002) < 1e-9);
    assert.ok(Math.abs(cmp.estimatedSavingsUsd - 220) < 1e-6);
    assert.ok(cmp.estimatedSavingsBps > 20);
    const preview = renderImpactPreview(cmp, 'ETH');
    assert.match(preview, /Single market order/);
    assert.match(preview, /TWAP \(5 slices\)/);
    assert.match(preview, /Estimated savings from slicing: \$220\.00/);
  });

  it('computes positive savings for sells and flags lower bound when lump sum exhausts book', () => {
    const book = makeBook();
    // 100 ETH sell exceeds 80 ETH visible bids, whereas 10 slices of 10 ETH fit in top bid
    const cmp = compareLumpSumVsTwap(book, 'sell', Array.from({ length: 10 }, () => '10'));
    assert.equal(cmp.lumpSum.covered, false);
    assert.equal(cmp.twap.allSlicesCovered, true);
    assert.equal(cmp.savingsLowerBound, true);
    assert.ok(cmp.estimatedSavingsUsd > 0);
    const preview = renderImpactPreview(cmp, 'ETH');
    assert.match(preview, /at least \$/);
  });

  it('returns zero savings for a single slice', () => {
    const book = makeBook();
    const cmp = compareLumpSumVsTwap(book, 'buy', ['10']);
    assert.equal(cmp.estimatedSavingsUsd, 0);
    assert.equal(cmp.estimatedSavingsBps, 0);
  });
});

describe('execution guardrails', () => {
  it('passes when all thresholds are respected', () => {
    const book = makeBook();
    const summary = summariseOrderBook(book, 'buy');
    const fill = estimateBookFill(book, 'buy', 5);
    const res = evaluateSliceGuardrails({
      spreadBps: summary.spreadBps,
      fill,
      guardrails: { maxSpreadBps: 15, maxSlippageBps: 10, maxNotionalUsd: 20000 },
    });
    assert.equal(res.passed, true);
    assert.deepEqual(res.reasons, []);
    assert.equal(hasGuardrails({ maxSpreadBps: 15 }), true);
    assert.equal(hasGuardrails({}), false);
    assert.match(formatGuardrailsSummary({ maxSpreadBps: 15, maxNotionalUsd: 20000 }), /max spread 15\.00 bps/);
  });

  it('blocks slices that breach spread, slippage and notional thresholds', () => {
    const book = makeBook();
    const summary = summariseOrderBook(book, 'buy');
    const fill = estimateBookFill(book, 'buy', 25);
    const res = evaluateSliceGuardrails({
      spreadBps: summary.spreadBps,
      fill,
      guardrails: { maxSpreadBps: 5, maxSlippageBps: 10, maxNotionalUsd: 25000 },
    });
    assert.equal(res.passed, false);
    assert.equal(res.reasons.length, 3);
    assert.match(res.reasons[0] ?? '', /spread/);
    assert.match(res.reasons[1] ?? '', /slippage/);
    assert.match(res.reasons[2] ?? '', /slice notional/);
  });

  it('blocks when visible L2 depth is insufficient under maxSlippageBps', () => {
    const book = makeBook();
    const summary = summariseOrderBook(book, 'buy');
    const fill = estimateBookFill(book, 'buy', 120);
    const res = evaluateSliceGuardrails({
      spreadBps: summary.spreadBps,
      fill,
      guardrails: { maxSlippageBps: 50 },
    });
    assert.equal(res.passed, false);
    assert.match(res.reasons[0] ?? '', /insufficient L2 depth/);
  });
});

describe('schedule export (CSV, JSON, JSONL)', () => {
  const sampleSlice: ScheduledSlice = {
    sliceIndex: 1,
    totalSlices: 2,
    scheduledAt: '2026-12-22T09:50:00.000Z',
    coin: 'ETH',
    side: 'buy',
    size: '10',
    midPrice: '2001',
    limitPrice: '2002',
    tif: 'Ioc',
    reduceOnly: false,
    spreadBps: 9.995,
    estimatedVwap: 2002,
    estimatedSlippageBps: 4.9975,
    estimatedNotionalUsd: 20020,
    bookCovered: true,
    status: 'blocked',
    guardrailReasons: ['spread 10.00 bps > max 5.00 bps', 'slice notional $20,020.00 > max $10,000.00'],
  };

  function makeReport(): ScheduleReport {
    const book = makeBook();
    return {
      generatedAt: '2026-12-22T09:50:00.000Z',
      network: 'mainnet',
      mode: 'plan',
      coin: 'ETH',
      side: 'buy',
      totalSize: '20',
      slices: 2,
      intervalSeconds: 30,
      offsetBps: 5,
      tif: 'Ioc',
      reduceOnly: false,
      guardrails: { maxSpreadBps: 5, maxSlippageBps: null, maxNotionalUsd: 10000 },
      impactPreview: compareLumpSumVsTwap(book, 'buy', ['10', '10']),
      summary: { planned: 1, submitted: 0, filled: 0, rejected: 0, blocked: 1, remaining: 0 },
      schedule: [
        sampleSlice,
        {
          ...sampleSlice,
          sliceIndex: 2,
          scheduledAt: '2026-12-22T09:50:30.000Z',
          status: 'planned',
          guardrailReasons: [],
        },
      ],
    };
  }

  it('infers export format from extension or explicit --format', () => {
    assert.equal(resolveExportFormat('out/plan.csv'), 'csv');
    assert.equal(resolveExportFormat('out/plan.JSON'), 'json');
    assert.equal(resolveExportFormat('out/plan.jsonl'), 'jsonl');
    assert.equal(resolveExportFormat('out/plan.ndjson'), 'jsonl');
    assert.equal(resolveExportFormat('out/plan.txt', 'csv'), 'csv');
    assert.throws(() => resolveExportFormat('out/plan.txt'), /Cannot infer export format/);
    assert.throws(() => resolveExportFormat('out/plan.csv', 'xml'), /--format/);
  });

  it('escapes RFC 4180 CSV cells containing commas or quotes', () => {
    assert.equal(escapeCsvCell('plain'), 'plain');
    assert.equal(escapeCsvCell('a,b'), '"a,b"');
    assert.equal(escapeCsvCell('say "hi"'), '"say ""hi"""');
  });

  it('serialises and writes valid CSV, JSON and JSONL files', () => {
    const report = makeReport();
    const dir = mkdtempSync(join(tmpdir(), 'hl-twap-export-'));
    try {
      const csvPath = join(dir, 'nested', 'schedule.csv');
      const jsonPath = join(dir, 'schedule.json');
      const jsonlPath = join(dir, 'schedule.jsonl');

      const csvRes = writeScheduleExport(csvPath, report);
      const jsonRes = writeScheduleExport(jsonPath, report);
      const jsonlRes = writeScheduleExport(jsonlPath, report);

      assert.equal(csvRes.format, 'csv');
      assert.equal(jsonRes.format, 'json');
      assert.equal(jsonlRes.format, 'jsonl');

      const csvText = readFileSync(csvPath, 'utf8');
      assert.equal(csvText, serialiseScheduleCsv(report.schedule));
      const csvLines = csvText.trim().split('\n');
      assert.equal(csvLines.length, 3);
      assert.match(csvLines[0] ?? '', /^slice_index,total_slices,scheduled_at,/);
      // Guardrail reasons contain a comma ($20,020.00), so it must be quoted in CSV.
      assert.match(csvLines[1] ?? '', /"spread 10\.00 bps > max 5\.00 bps; slice notional \$20,020\.00 > max \$10,000\.00"$/);

      const parsedJson = JSON.parse(readFileSync(jsonPath, 'utf8')) as ScheduleReport;
      assert.equal(readFileSync(jsonPath, 'utf8'), serialiseScheduleJson(report));
      assert.equal(parsedJson.coin, 'ETH');
      assert.equal(parsedJson.schedule.length, 2);
      assert.equal(parsedJson.summary.blocked, 1);

      const jsonlText = readFileSync(jsonlPath, 'utf8');
      assert.equal(jsonlText, serialiseScheduleJsonl(report));
      const jsonlLines = jsonlText.trim().split('\n').map((line) => JSON.parse(line) as { sliceIndex: number; network: string });
      assert.equal(jsonlLines.length, 2);
      assert.equal(jsonlLines[0]?.sliceIndex, 1);
      assert.equal(jsonlLines[0]?.network, 'mainnet');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('v1.1.0 twap CLI flags', () => {
  it('parses guardrails, plan, dry-run and export options', () => {
    const parsed = parseCliArgs([
      'twap',
      'BTC',
      'buy',
      '0.5',
      '--slices',
      '5',
      '--interval',
      '30',
      '--dry-run',
      '--plan',
      '--max-spread-bps',
      '2.5',
      '--max-slippage-bps',
      '5',
      '--max-notional-usd',
      '25000',
      '--out',
      'plan.jsonl',
    ]);
    assert.deepEqual(parsed, {
      command: 'twap',
      coin: 'BTC',
      side: 'buy',
      totalSize: '0.5',
      slices: 5,
      interval: 30,
      offsetBps: 5,
      tif: 'Ioc',
      reduceOnly: false,
      live: false,
      testnet: false,
      plan: true,
      maxSpreadBps: 2.5,
      maxSlippageBps: 5,
      maxNotionalUsd: 25000,
      out: 'plan.jsonl',
      format: 'jsonl',
    });
  });

  it('rejects conflicting flags and invalid guardrail or export values', () => {
    assert.throws(() => parseCliArgs(['twap', 'BTC', 'buy', '0.1', '--slices', '2', '--dry-run', '--live']), UsageError);
    assert.throws(() => parseCliArgs(['twap', 'BTC', 'buy', '0.1', '--slices', '2', '--plan', '--live']), UsageError);
    assert.throws(() => parseCliArgs(['twap', 'BTC', 'buy', '0.1', '--slices', '2', '--max-spread-bps', '0']), UsageError);
    assert.throws(() => parseCliArgs(['twap', 'BTC', 'buy', '0.1', '--slices', '2', '--max-slippage-bps', '-1']), UsageError);
    assert.throws(() => parseCliArgs(['twap', 'BTC', 'buy', '0.1', '--slices', '2', '--max-notional-usd', '0']), UsageError);
    assert.throws(() => parseCliArgs(['twap', 'BTC', 'buy', '0.1', '--slices', '2', '--format', 'csv']), UsageError);
    assert.throws(() => parseCliArgs(['twap', 'BTC', 'buy', '0.1', '--slices', '2', '--out', 'plan.xml']), UsageError);
  });
});
