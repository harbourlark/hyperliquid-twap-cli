/**
 * Small argument parser built on Node.js built-ins only.
 */
import { parseArgs, type ParseArgsConfig } from 'node:util';
import { resolveExportFormat, type ExportFormat } from './schedule.js';

export type CommandName = 'markets' | 'book' | 'ladder' | 'twap' | 'native-twap' | 'positions' | 'cancel-all';

export type MarketSort = 'volume' | 'funding' | 'oi';
export type TimeInForce = 'Ioc' | 'Gtc' | 'Alo';

export interface MarketsOptions {
  command: 'markets';
  dex?: string;
  top: number;
  sort: MarketSort;
  json: boolean;
  testnet: boolean;
}

export interface BookOptions {
  command: 'book';
  coin: string;
  levels: number;
  once: boolean;
  duration?: number;
  testnet: boolean;
}

export interface LadderOptions {
  command: 'ladder';
  coin: string;
  side: 'buy' | 'sell';
  totalSize: string;
  from: string;
  to: string;
  levels: number;
  postOnly: boolean;
  reduceOnly: boolean;
  live: boolean;
  testnet: boolean;
}

export interface TwapOptions {
  command: 'twap';
  coin: string;
  side: 'buy' | 'sell';
  totalSize: string;
  slices: number;
  interval: number;
  offsetBps: number;
  tif: TimeInForce;
  reduceOnly: boolean;
  live: boolean;
  testnet: boolean;
  plan?: boolean;
  maxSpreadBps?: number;
  maxSlippageBps?: number;
  maxNotionalUsd?: number;
  out?: string;
  format?: ExportFormat;
}

export interface PositionsOptions {
  command: 'positions';
  dex?: string;
  address?: string;
  json: boolean;
  testnet: boolean;
}

export interface CancelAllOptions {
  command: 'cancel-all';
  coin?: string;
  live: boolean;
  testnet: boolean;
}

export interface NativeTwapOptions {
  command: 'native-twap';
  action: 'list' | 'watch' | 'fills' | 'report' | 'submit' | 'cancel';
  fromFile?: string;
  save?: string;
  address?: string;
  coin?: string;
  side?: 'buy' | 'sell';
  size?: string;
  id?: number;
  minutes: number;
  reduceOnly: boolean;
  randomise: boolean;
  active: boolean;
  limit: number;
  days: number;
  samples: number;
  interval: number;
  out?: string;
  live: boolean;
  json: boolean;
  testnet: boolean;
}

export interface HelpRequest {
  command: 'help';
  topic?: string;
}

export interface VersionRequest {
  command: 'version';
}

export type ParsedCommand =
  | MarketsOptions
  | BookOptions
  | LadderOptions
  | TwapOptions
  | NativeTwapOptions
  | PositionsOptions
  | CancelAllOptions
  | HelpRequest
  | VersionRequest;

export class UsageError extends Error {
  override name = 'UsageError';
}

type OptionSpec = NonNullable<ParseArgsConfig['options']>;

const GLOBAL_HELP_FLAGS: OptionSpec = {
  help: { type: 'boolean', short: 'h' },
};

function parse(args: string[], options: OptionSpec, allowPositionals: boolean) {
  try {
    return parseArgs({
      args,
      options: { ...options, ...GLOBAL_HELP_FLAGS },
      allowPositionals,
      strict: true,
    });
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
}

function parseNumber(flag: string, value: string | undefined, fallback: number): number {
  if (value === undefined) {
    return fallback;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    throw new UsageError(`--${flag} must be a number, received "${value}"`);
  }
  return parsed;
}

function parseInteger(flag: string, value: string | undefined, fallback: number, min: number, max = Number.MAX_SAFE_INTEGER): number {
  const parsed = parseNumber(flag, value, fallback);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new UsageError(`--${flag} must be an integer between ${min} and ${max}, received "${value ?? fallback}"`);
  }
  return parsed;
}

function requireDecimal(label: string, value: string | undefined): string {
  if (value === undefined) {
    throw new UsageError(`${label} is required`);
  }
  if (!/^\d+(\.\d+)?$/.test(value) || Number(value) <= 0) {
    throw new UsageError(`${label} must be a positive decimal number, received "${value}"`);
  }
  return value;
}

function parseSide(value: string | undefined): 'buy' | 'sell' {
  const side = value?.toLowerCase();
  if (side !== 'buy' && side !== 'sell') {
    throw new UsageError(`Side must be "buy" or "sell", received "${value ?? ''}"`);
  }
  return side;
}

function parseCoin(value: string | undefined): string {
  if (!value || value.startsWith('-')) {
    throw new UsageError('COIN is required, for example BTC');
  }
  return value;
}

function expectPositionals(positionals: string[], expected: number, usage: string): void {
  if (positionals.length > expected) {
    throw new UsageError(`Unexpected argument "${positionals[expected]}". Usage: ${usage}`);
  }
}

type OptionValue = string | boolean | (string | boolean)[] | undefined;

function str(value: OptionValue): string | undefined {
  if (Array.isArray(value)) {
    throw new UsageError('Options cannot be repeated');
  }
  return typeof value === 'string' ? value : undefined;
}

function bool(value: OptionValue): boolean {
  return value === true;
}

export const COMMANDS: readonly CommandName[] = ['markets', 'book', 'ladder', 'twap', 'native-twap', 'positions', 'cancel-all'];

function parseDex(value: OptionValue): string | undefined {
  const dex = str(value);
  if (dex !== undefined && !/^[A-Za-z0-9_-]+$/.test(dex)) {
    throw new UsageError('--dex must be a HIP-3 DEX name, received "' + dex + '"');
  }
  return dex;
}

export function parseCliArgs(argv: string[]): ParsedCommand {
  const [first, ...rest] = argv;
  if (first === undefined || first === 'help' || first === '--help' || first === '-h') {
    return { command: 'help', topic: rest[0] };
  }
  if (first === '--version' || first === '-v' || first === 'version') {
    return { command: 'version' };
  }
  if (!(COMMANDS as readonly string[]).includes(first)) {
    throw new UsageError(`Unknown command "${first}". Run "hl-twap help" to see the available commands.`);
  }
  const command = first as CommandName;

  switch (command) {
    case 'markets': {
      const { values } = parse(rest, {
        top: { type: 'string' },
        dex: { type: 'string' },
        sort: { type: 'string' },
        json: { type: 'boolean' },
        testnet: { type: 'boolean' },
      }, false);
      if (bool(values.help)) return { command: 'help', topic: command };
      const sort = str(values.sort) ?? 'volume';
      if (sort !== 'volume' && sort !== 'funding' && sort !== 'oi') {
        throw new UsageError(`--sort must be volume, funding or oi, received "${sort}"`);
      }
      const dex = parseDex(values.dex);
      return {
        command,
        ...(dex !== undefined ? { dex } : {}),
        top: parseInteger('top', str(values.top), 20, 1, 1000),
        sort,
        json: bool(values.json),
        testnet: bool(values.testnet),
      };
    }
    case 'book': {
      const { values, positionals } = parse(rest, {
        levels: { type: 'string' },
        once: { type: 'boolean' },
        duration: { type: 'string' },
        testnet: { type: 'boolean' },
      }, true);
      if (bool(values.help)) return { command: 'help', topic: command };
      expectPositionals(positionals, 1, 'hl-twap book <COIN> [--levels N] [--once] [--duration SECONDS]');
      const durationRaw = str(values.duration);
      const duration = durationRaw === undefined ? undefined : parseNumber('duration', durationRaw, 0);
      if (duration !== undefined && duration <= 0) {
        throw new UsageError('--duration must be greater than zero');
      }
      return {
        command,
        coin: parseCoin(positionals[0]),
        levels: parseInteger('levels', str(values.levels), 10, 1, 20),
        once: bool(values.once),
        ...(duration !== undefined ? { duration } : {}),
        testnet: bool(values.testnet),
      };
    }
    case 'ladder': {
      const { values, positionals } = parse(rest, {
        from: { type: 'string' },
        to: { type: 'string' },
        levels: { type: 'string' },
        'post-only': { type: 'boolean' },
        'reduce-only': { type: 'boolean' },
        live: { type: 'boolean' },
        testnet: { type: 'boolean' },
      }, true);
      if (bool(values.help)) return { command: 'help', topic: command };
      expectPositionals(positionals, 3, 'hl-twap ladder <COIN> <buy|sell> <TOTAL_SIZE> --from PRICE --to PRICE --levels N');
      return {
        command,
        coin: parseCoin(positionals[0]),
        side: parseSide(positionals[1]),
        totalSize: requireDecimal('TOTAL_SIZE', positionals[2]),
        from: requireDecimal('--from', str(values.from)),
        to: requireDecimal('--to', str(values.to)),
        levels:
          str(values.levels) === undefined
            ? missingLevels()
            : parseInteger('levels', str(values.levels), 0, 1, 100),
        postOnly: bool(values['post-only']),
        reduceOnly: bool(values['reduce-only']),
        live: bool(values.live),
        testnet: bool(values.testnet),
      };
    }
    case 'twap': {
      const { values, positionals } = parse(rest, {
        slices: { type: 'string' },
        interval: { type: 'string' },
        'offset-bps': { type: 'string' },
        tif: { type: 'string' },
        'reduce-only': { type: 'boolean' },
        'dry-run': { type: 'boolean' },
        plan: { type: 'boolean' },
        'max-spread-bps': { type: 'string' },
        'max-slippage-bps': { type: 'string' },
        'max-notional-usd': { type: 'string' },
        out: { type: 'string' },
        format: { type: 'string' },
        live: { type: 'boolean' },
        testnet: { type: 'boolean' },
      }, true);
      if (bool(values.help)) return { command: 'help', topic: command };
      expectPositionals(positionals, 3, 'hl-twap twap <COIN> <buy|sell> <TOTAL_SIZE> --slices N --interval SECONDS');
      if (str(values.slices) === undefined) {
        throw new UsageError('--slices is required');
      }
      const live = bool(values.live);
      const dryRun = bool(values['dry-run']);
      const plan = bool(values.plan);
      if (live && dryRun) {
        throw new UsageError('Cannot combine --dry-run with --live');
      }
      if (live && plan) {
        throw new UsageError('Cannot combine --plan with --live');
      }
      const interval = parseNumber('interval', str(values.interval), 30);
      if (interval < 0) {
        throw new UsageError('--interval must be zero or greater');
      }
      const tifRaw = str(values.tif) ?? 'Ioc';
      const tif = normaliseTif(tifRaw);

      const maxSpreadRaw = str(values['max-spread-bps']);
      const maxSpreadBps = maxSpreadRaw === undefined ? undefined : parseNumber('max-spread-bps', maxSpreadRaw, 0);
      if (maxSpreadBps !== undefined && maxSpreadBps <= 0) {
        throw new UsageError('--max-spread-bps must be greater than zero');
      }

      const maxSlippageRaw = str(values['max-slippage-bps']);
      const maxSlippageBps =
        maxSlippageRaw === undefined ? undefined : parseNumber('max-slippage-bps', maxSlippageRaw, 0);
      if (maxSlippageBps !== undefined && maxSlippageBps < 0) {
        throw new UsageError('--max-slippage-bps must be zero or greater');
      }

      const maxNotionalRaw = str(values['max-notional-usd']);
      const maxNotionalUsd =
        maxNotionalRaw === undefined ? undefined : parseNumber('max-notional-usd', maxNotionalRaw, 0);
      if (maxNotionalUsd !== undefined && maxNotionalUsd <= 0) {
        throw new UsageError('--max-notional-usd must be greater than zero');
      }

      const out = str(values.out)?.trim();
      const formatRaw = str(values.format);
      if (values.out !== undefined && (!out || out.length === 0)) {
        throw new UsageError('--out requires a file path');
      }
      if (formatRaw !== undefined && out === undefined) {
        throw new UsageError('--format requires --out <file>');
      }
      let format: ExportFormat | undefined;
      if (out !== undefined) {
        try {
          format = resolveExportFormat(out, formatRaw);
        } catch (error) {
          throw new UsageError(error instanceof Error ? error.message : String(error));
        }
      }

      return {
        command,
        coin: parseCoin(positionals[0]),
        side: parseSide(positionals[1]),
        totalSize: requireDecimal('TOTAL_SIZE', positionals[2]),
        slices: parseInteger('slices', str(values.slices), 0, 1, 10000),
        interval,
        offsetBps: parseNumber('offset-bps', str(values['offset-bps']), 5),
        tif,
        reduceOnly: bool(values['reduce-only']),
        live,
        testnet: bool(values.testnet),
        ...(plan ? { plan: true } : {}),
        ...(maxSpreadBps !== undefined ? { maxSpreadBps } : {}),
        ...(maxSlippageBps !== undefined ? { maxSlippageBps } : {}),
        ...(maxNotionalUsd !== undefined ? { maxNotionalUsd } : {}),
        ...(out !== undefined ? { out } : {}),
        ...(format !== undefined ? { format } : {}),
      };
    }
    case 'positions': {
      const { values, positionals } = parse(rest, {
        address: { type: 'string' },
        dex: { type: 'string' },
        json: { type: 'boolean' },
        testnet: { type: 'boolean' },
      }, true);
      if (bool(values.help)) return { command: 'help', topic: command };
      expectPositionals(positionals, 0, 'hl-twap positions [--address 0x...]');
      const address = str(values.address);
      const dex = parseDex(values.dex);
      if (address !== undefined) {
        assertAddress(address);
      }
      return {
        command,
        ...(address !== undefined ? { address } : {}),
        ...(dex !== undefined ? { dex } : {}),
        json: bool(values.json),
        testnet: bool(values.testnet),
      };
    }
    case 'native-twap': {
      const nativeActions = ['list', 'watch', 'fills', 'report', 'submit', 'cancel'] as const;
      const firstAction = rest[0] ?? 'list';
      const initial = nativeActions.find(a => a === firstAction);
      if (rest[0] !== undefined && !rest[0].startsWith('-') && !initial)
        throw new UsageError('native-twap action must be list, watch, fills, report, submit or cancel');
      const action = initial ?? 'list';
      const args = initial ? rest.slice(1) : rest;
      const common: OptionSpec = {
        address: { type: 'string' },
        coin: { type: 'string' },
        json: { type: 'boolean' },
        testnet: { type: 'boolean' },
      };
      const specific: Record<typeof action, OptionSpec> = {
        list: { active: { type: 'boolean' }, id: { type: 'string' }, limit: { type: 'string' }, out: { type: 'string' } },
        watch: { active: { type: 'boolean' }, id: { type: 'string' }, samples: { type: 'string' }, interval: { type: 'string' } },
        fills: { id: { type: 'string' }, days: { type: 'string' }, out: { type: 'string' } },
        report: { id: { type: 'string' }, days: { type: 'string' }, limit: { type: 'string' }, out: { type: 'string' }, 'from-file': { type: 'string' }, save: { type: 'string' } },
        submit: { minutes: { type: 'string' }, 'reduce-only': { type: 'boolean' }, randomise: { type: 'boolean' }, live: { type: 'boolean' }, 'dry-run': { type: 'boolean' } },
        cancel: { live: { type: 'boolean' }, 'dry-run': { type: 'boolean' } },
      };
      const { values, positionals } = parse(args, { ...common, ...specific[action] }, true);
      if (bool(values.help)) return { command: 'help', topic: command };
      const address = str(values.address);
      if (address !== undefined) assertAddress(address);
      let coin = str(values.coin);
      let side: 'buy' | 'sell' | undefined;
      let size: string | undefined;
      let idText = str(values.id);
      if (action === 'submit') {
        expectPositionals(positionals, 3, 'hl-twap native-twap submit <COIN> <buy|sell> <SIZE>');
        if (coin !== undefined) throw new UsageError('Pass the coin as a positional argument to submit');
        coin = parseCoin(positionals[0]);
        side = parseSide(positionals[1]);
        size = requireDecimal('SIZE', positionals[2]);
      } else if (action === 'cancel') {
        expectPositionals(positionals, 1, 'hl-twap native-twap cancel <ID>');
        idText = positionals[0];
        if (idText === undefined) throw new UsageError('TWAP ID is required');
      } else expectPositionals(positionals, 0, 'hl-twap native-twap ' + action);
      if (idText !== undefined && !/^\d+$/.test(idText))
        throw new UsageError('TWAP ID must be a non-negative integer');
      const id = idText === undefined ? undefined : parseInteger('id', idText, 0, 0);
      const live = bool(values.live);
      if (live && bool(values['dry-run'])) throw new UsageError('--live and --dry-run cannot be combined');
      const out = str(values.out);
      if (out !== undefined && !/\.(csv|json|jsonl)$/i.test(out))
        throw new UsageError('--out must end in .csv, .json or .jsonl');
      const fromFile = str(values['from-file']);
      const save = str(values.save);
      if (fromFile !== undefined) {
        if (!fromFile.trim()) throw new UsageError('--from-file requires a file path');
        if (address !== undefined || values.days !== undefined || save !== undefined || bool(values.testnet))
          throw new UsageError('--from-file cannot be combined with --address, --days, --save or --testnet');
      }
      if (save !== undefined && !save.toLowerCase().endsWith('.json')) throw new UsageError('--save must end in .json');
      const samples = action === 'watch' ? parseInteger('samples', str(values.samples), 20, 1) : 1;
      const interval = parseInteger('interval', str(values.interval), 15, 1);
      return {
        command, action,
        ...(address !== undefined ? { address } : {}),
        ...(coin !== undefined ? { coin } : {}),
        ...(side !== undefined ? { side } : {}),
        ...(size !== undefined ? { size } : {}),
        ...(id !== undefined ? { id } : {}),
        ...(out !== undefined ? { out } : {}),
        ...(fromFile !== undefined ? { fromFile } : {}),
        ...(save !== undefined ? { save } : {}),
        minutes: parseInteger('minutes', str(values.minutes), 30, 5),
        reduceOnly: bool(values['reduce-only']),
        randomise: bool(values.randomise),
        active: bool(values.active),
        limit: parseInteger('limit', str(values.limit), 20, 1),
        days: parseInteger('days', str(values.days), 7, 1, 365),
        samples, interval, live,
        json: bool(values.json),
        testnet: bool(values.testnet),
      };
    }
    case 'cancel-all': {
      const { values, positionals } = parse(rest, {
        coin: { type: 'string' },
        live: { type: 'boolean' },
        testnet: { type: 'boolean' },
      }, true);
      if (bool(values.help)) return { command: 'help', topic: command };
      expectPositionals(positionals, 0, 'hl-twap cancel-all [--coin COIN]');
      const coin = str(values.coin);
      return {
        command,
        ...(coin !== undefined ? { coin } : {}),
        live: bool(values.live),
        testnet: bool(values.testnet),
      };
    }
  }
}

function missingLevels(): never {
  throw new UsageError('--levels is required');
}

export function normaliseTif(value: string): TimeInForce {
  const lower = value.toLowerCase();
  if (lower === 'ioc') return 'Ioc';
  if (lower === 'gtc') return 'Gtc';
  if (lower === 'alo') return 'Alo';
  throw new UsageError(`--tif must be Ioc, Gtc or Alo, received "${value}"`);
}

export function assertAddress(address: string): void {
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) {
    throw new UsageError(`Address must be a 42 character hex string starting with 0x, received "${address}"`);
  }
}
