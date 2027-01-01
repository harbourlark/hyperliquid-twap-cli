import type { OrderBookLevel, OrderBookResponse } from '@siebly/hyperliquid-api';
import type { BookOptions } from '../args.js';
import { createRestClient, createWebsocketClient, findMarket, loadHip3Markets, loadPerpMarkets } from '../hyperliquid.js';
import { type Column, formatPriceDisplay, formatTime, renderTable } from '../table.js';

interface BookStats {
  bestBid: number;
  bestAsk: number;
  mid: number;
  spread: number;
  spreadBps: number;
}

export function bookStats(book: OrderBookResponse): BookStats | undefined {
  const bid = book.levels[0][0];
  const ask = book.levels[1][0];
  if (!bid || !ask) {
    return undefined;
  }
  const bestBid = Number(bid.px);
  const bestAsk = Number(ask.px);
  const mid = (bestBid + bestAsk) / 2;
  const spread = bestAsk - bestBid;
  return { bestBid, bestAsk, mid, spread, spreadBps: mid > 0 ? (spread / mid) * 10000 : 0 };
}

function formatSpread(value: number): string {
  return value.toLocaleString('en-US', { maximumFractionDigits: 8 });
}

export function renderBook(book: OrderBookResponse, levels: number): string {
  const bids = book.levels[0].slice(0, levels);
  const asks = book.levels[1].slice(0, levels);
  const rows: string[][] = [];
  const count = Math.max(bids.length, asks.length);
  let bidCumulative = 0;
  let askCumulative = 0;
  const bidCumulatives = bids.map((level) => (bidCumulative += Number(level.sz)));
  const askCumulatives = asks.map((level) => (askCumulative += Number(level.sz)));
  for (let i = 0; i < count; i += 1) {
    const bid: OrderBookLevel | undefined = bids[i];
    const ask: OrderBookLevel | undefined = asks[i];
    rows.push([
      bid ? (bidCumulatives[i] ?? 0).toLocaleString('en-US', { maximumFractionDigits: 6 }) : '',
      bid ? bid.sz : '',
      bid ? String(bid.n) : '',
      bid ? formatPriceDisplay(bid.px) : '',
      ask ? formatPriceDisplay(ask.px) : '',
      ask ? String(ask.n) : '',
      ask ? ask.sz : '',
      ask ? (askCumulatives[i] ?? 0).toLocaleString('en-US', { maximumFractionDigits: 6 }) : '',
    ]);
  }
  const table = renderTable(
    [
      { header: 'Bid total', align: 'right' },
      { header: 'Bid size', align: 'right' },
      { header: 'Orders', align: 'right' },
      { header: 'Bid', align: 'right' },
      { header: 'Ask', align: 'left' },
      { header: 'Orders', align: 'right' },
      { header: 'Ask size', align: 'right' },
      { header: 'Ask total', align: 'right' },
    ],
    rows,
  );
  const stats = bookStats(book);
  const summary = stats
    ? `Mid ${formatPriceDisplay(stats.mid.toFixed(8).replace(/0+$/, '').replace(/\.$/, ''))}   Spread ${formatSpread(stats.spread)} USD (${stats.spreadBps.toFixed(2)} bps)`
    : 'One side of the book is empty';
  return `${table}\n\n${summary}`;
}

const STREAM_COLUMNS: Column[] = [
  { header: 'Time (UTC)' },
  { header: '#', align: 'right' },
  { header: 'Best bid', align: 'right' },
  { header: 'Bid size', align: 'right' },
  { header: 'Best ask', align: 'right' },
  { header: 'Ask size', align: 'right' },
  { header: 'Mid', align: 'right' },
  { header: 'Spread (USD)', align: 'right' },
  { header: 'Spread (bps)', align: 'right' },
];

function trimZeros(text: string): string {
  return text.includes('.') ? text.replace(/0+$/, '').replace(/\.$/, '') : text;
}

async function resolveCoin(options: BookOptions): Promise<string> {
  const client = createRestClient(options.testnet);
  const separator = options.coin.indexOf(':');
  if (separator !== -1) {
    const dex = options.coin.slice(0, separator);
    if (!dex || dex.toLowerCase() === 'all' || separator === options.coin.length - 1) {
      throw new Error('Use a HIP-3 market name such as xyz:XYZ100.');
    }
    return findMarket(await loadHip3Markets(client, dex), options.coin).asset.name;
  }
  const markets = await loadPerpMarkets(client);
  return findMarket(markets, options.coin).asset.name;
}

async function runOnce(options: BookOptions, coin: string): Promise<void> {
  const client = createRestClient(options.testnet);
  const book = await client.getOrderBook({ coin });
  if (!book) {
    throw new Error(`No order book available for ${coin}`);
  }
  console.log(`${coin} order book snapshot (${options.testnet ? 'testnet' : 'mainnet'}) at ${formatTime(new Date(book.time))} UTC\n`);
  console.log(renderBook(book, options.levels));
}

async function runStream(options: BookOptions, coin: string): Promise<void> {
  const ws = createWebsocketClient(options.testnet);
  let updates = 0;
  const streamRows: string[][] = [];
  let stopping = false;

  console.log(
    `Streaming ${coin} L2 order book (${options.testnet ? 'testnet' : 'mainnet'}, ${options.levels} levels)${
      options.duration !== undefined ? ` for ${options.duration}s` : ', press Ctrl+C to stop'
    }\n`,
  );
  const done = new Promise<void>((resolve) => {
    const stop = (): void => {
      if (!stopping) {
        stopping = true;
        resolve();
      }
    };
    if (options.duration !== undefined) {
      setTimeout(stop, options.duration * 1000);
    }
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });

  ws.on('message', (event) => {
    if (event.channel !== 'l2Book' || event.data.coin !== coin) {
      return;
    }
    updates += 1;
    const book = event.data;
    const stats = bookStats(book);
    const bid = book.levels[0][0];
    const ask = book.levels[1][0];
    streamRows.push([
      formatTime(new Date(book.time)),
      String(updates),
      bid ? formatPriceDisplay(bid.px) : '-',
      bid?.sz ?? '-',
      ask ? formatPriceDisplay(ask.px) : '-',
      ask?.sz ?? '-',
      stats ? formatPriceDisplay(trimZeros(stats.mid.toFixed(6))) : '-',
      stats ? formatSpread(stats.spread) : '-',
      stats ? stats.spreadBps.toFixed(2) : '-',
    ]);
    process.stdout.write(renderTable(STREAM_COLUMNS, streamRows.slice(-1)).split('\n')[2] + '\n');
  });

  ws.on('exception', (event) => {
    console.error('WebSocket notice:', JSON.stringify(event.event ?? event));
  });

  try {
    process.stdout.write(renderTable(STREAM_COLUMNS, []).split('\n').slice(0, 2).join('\n') + '\n');
    await ws.subscribe({ type: 'l2Book', coin, fast: true });
    await done;
  } finally {
    ws.close();
  }
  console.log(`\nStream closed after ${updates} update${updates === 1 ? '' : 's'}.`);
}

export async function runBook(options: BookOptions): Promise<void> {
  const coin = await resolveCoin(options);
  if (options.once) {
    await runOnce(options, coin);
  } else {
    await runStream(options, coin);
  }
}
