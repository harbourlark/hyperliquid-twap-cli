/**
 * Thin helpers around @siebly/hyperliquid-api.
 */
import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import {
  RestClient,
  WebsocketClient,
  type OrderBookResponse,
  type PerpAsset,
  type PerpAssetContext,
} from '@siebly/hyperliquid-api';

export function loadDotEnv(): void {
  if (existsSync('.env')) {
    try {
      loadEnvFile('.env');
    } catch {
      // Ignore unreadable .env files; explicit environment variables still apply.
    }
  }
}

export function createRestClient(testnet: boolean, withSigner = false): RestClient {
  const privateKey = process.env.HYPERLIQUID_PRIVATE_KEY?.trim();
  const accountAddress = process.env.HYPERLIQUID_ACCOUNT_ADDRESS?.trim();
  return new RestClient({
    testnet,
    ...(withSigner && privateKey ? { privateKey } : {}),
    ...(accountAddress ? { accountAddress } : {}),
  });
}

const quietLogger = {
  trace: (): void => {},
  info: (): void => {},
  error: (...params: unknown[]): void => {
    console.error(...params);
  },
};

export function createWebsocketClient(testnet: boolean): WebsocketClient {
  return new WebsocketClient({ testnet, connectionTimeout: 5000 }, quietLogger);
}

export function requirePrivateKey(): string {
  const key = process.env.HYPERLIQUID_PRIVATE_KEY?.trim();
  if (!key) {
    throw new Error(
      'HYPERLIQUID_PRIVATE_KEY is required with --live. Use a dedicated Hyperliquid API Wallet (Agent Wallet), never your main wallet.',
    );
  }
  if (!/^(0x)?[0-9a-fA-F]{64}$/.test(key)) {
    throw new Error('HYPERLIQUID_PRIVATE_KEY must be a 32 byte hex private key');
  }
  return key;
}

export interface PerpMarket {
  index: number;
  asset: PerpAsset;
  context: PerpAssetContext;
}

export interface PerpSnapshot {
  markets: PerpMarket[];
}

export async function loadPerpMarkets(client: RestClient): Promise<PerpMarket[]> {
  const [meta, contexts] = await client.getPerpAssetContexts();
  const markets: PerpMarket[] = [];
  meta.universe.forEach((asset, index) => {
    const context = contexts[index];
    if (context && !asset.isDelisted) {
      markets.push({ index, asset, context });
    }
  });
  return markets;
}

/** Finds a perpetual by name, matching exactly first and then case-insensitively. */
export function findMarket(markets: PerpMarket[], coin: string): PerpMarket {
  const exact = markets.find((market) => market.asset.name === coin);
  if (exact) {
    return exact;
  }
  const lower = coin.toLowerCase();
  const insensitive = markets.filter((market) => market.asset.name.toLowerCase() === lower);
  if (insensitive.length === 1 && insensitive[0]) {
    return insensitive[0];
  }
  throw new Error(`Unknown perpetual "${coin}". Run "hl-twap markets" to list available coins.`);
}

export function midPriceOf(market: PerpMarket): string {
  return market.context.midPx ?? market.context.markPx;
}

export type Book = OrderBookResponse;
