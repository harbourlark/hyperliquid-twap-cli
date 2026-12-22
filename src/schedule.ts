/**
 * Structured TWAP schedule export in CSV, JSON and JSONL formats.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, extname } from 'node:path';
import type { TimeInForce } from './args.js';
import type { OrderSide, TwapImpactComparison } from './impact.js';

export type ExportFormat = 'csv' | 'json' | 'jsonl';

export type SliceStatus = 'planned' | 'blocked' | 'submitted' | 'filled' | 'rejected';

export interface ScheduledSlice {
  sliceIndex: number;
  totalSlices: number;
  scheduledAt: string;
  coin: string;
  side: OrderSide;
  size: string;
  midPrice: string;
  limitPrice: string;
  tif: TimeInForce;
  reduceOnly: boolean;
  spreadBps: number;
  estimatedVwap: number;
  estimatedSlippageBps: number;
  estimatedNotionalUsd: number;
  bookCovered: boolean;
  status: SliceStatus;
  guardrailReasons: string[];
}

export interface ScheduleSummary {
  planned: number;
  submitted: number;
  filled: number;
  rejected: number;
  blocked: number;
  remaining: number;
}

export interface ScheduleReport {
  generatedAt: string;
  network: 'mainnet' | 'testnet';
  mode: 'plan' | 'dry-run' | 'live';
  coin: string;
  side: OrderSide;
  totalSize: string;
  slices: number;
  intervalSeconds: number;
  offsetBps: number;
  tif: TimeInForce;
  reduceOnly: boolean;
  guardrails: {
    maxSpreadBps: number | null;
    maxSlippageBps: number | null;
    maxNotionalUsd: number | null;
  };
  impactPreview: TwapImpactComparison;
  summary: ScheduleSummary;
  schedule: ScheduledSlice[];
}

export function resolveExportFormat(outPath: string, explicitFormat?: string): ExportFormat {
  if (explicitFormat !== undefined) {
    const lower = explicitFormat.trim().toLowerCase();
    if (lower === 'csv' || lower === 'json' || lower === 'jsonl') {
      return lower;
    }
    throw new Error(`--format must be csv, json or jsonl, received "${explicitFormat}"`);
  }
  const ext = extname(outPath).toLowerCase();
  if (ext === '.csv') return 'csv';
  if (ext === '.json') return 'json';
  if (ext === '.jsonl' || ext === '.ndjson') return 'jsonl';
  throw new Error(
    `Cannot infer export format from "${outPath}". Use a .csv, .json or .jsonl extension, or pass --format csv|json|jsonl.`,
  );
}

export function escapeCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

const CSV_HEADERS = [
  'slice_index',
  'total_slices',
  'scheduled_at',
  'coin',
  'side',
  'size',
  'mid_price',
  'limit_price',
  'tif',
  'reduce_only',
  'spread_bps',
  'estimated_vwap',
  'estimated_slippage_bps',
  'estimated_notional_usd',
  'book_covered',
  'status',
  'guardrail_reasons',
];

export function serialiseScheduleCsv(slices: readonly ScheduledSlice[]): string {
  const lines = [CSV_HEADERS.join(',')];
  for (const row of slices) {
    const cells = [
      String(row.sliceIndex),
      String(row.totalSlices),
      row.scheduledAt,
      row.coin,
      row.side,
      row.size,
      row.midPrice,
      row.limitPrice,
      row.tif,
      String(row.reduceOnly),
      row.spreadBps.toFixed(4),
      row.estimatedVwap.toFixed(8).replace(/0+$/, '').replace(/\.$/, ''),
      row.estimatedSlippageBps.toFixed(4),
      row.estimatedNotionalUsd.toFixed(2),
      String(row.bookCovered),
      row.status,
      row.guardrailReasons.join('; '),
    ];
    lines.push(cells.map(escapeCsvCell).join(','));
  }
  return `${lines.join('\n')}\n`;
}

export function serialiseScheduleJsonl(report: ScheduleReport): string {
  const lines = report.schedule.map((row) =>
    JSON.stringify({
      network: report.network,
      mode: report.mode,
      ...row,
    }),
  );
  return lines.length > 0 ? `${lines.join('\n')}\n` : '';
}

export function serialiseScheduleJson(report: ScheduleReport): string {
  return `${JSON.stringify(report, null, 2)}\n`;
}

export function writeScheduleExport(
  outPath: string,
  report: ScheduleReport,
  explicitFormat?: string,
): { format: ExportFormat; bytes: number } {
  const format = resolveExportFormat(outPath, explicitFormat);
  const content =
    format === 'csv'
      ? serialiseScheduleCsv(report.schedule)
      : format === 'jsonl'
        ? serialiseScheduleJsonl(report)
        : serialiseScheduleJson(report);

  const dir = dirname(outPath);
  if (dir && dir !== '.') {
    mkdirSync(dir, { recursive: true });
  }
  writeFileSync(outPath, content, 'utf8');
  return { format, bytes: Buffer.byteLength(content, 'utf8') };
}
