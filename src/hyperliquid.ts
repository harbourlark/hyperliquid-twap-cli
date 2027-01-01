/**
 * Thin helpers around @siebly/hyperliquid-api.
 */
import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import {
  RestClient,
  WebsocketClient,
  type OrderBookResponse,
  type PerpDex,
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

export async function resolveHip3Dex(client: RestClient, requested: string): Promise<string> {
  const dexs = (await client.getPerpDexs()).filter((dex): dex is PerpDex => dex !== null);
  const found = dexs.find((dex) => dex.name === requested)
    ?? dexs.find((dex) => dex.name.toLowerCase() === requested.toLowerCase());
  if (!found) {
    throw new Error('Unknown HIP-3 DEX "' + requested + '". Available: ' + (dexs.map((dex) => dex.name).join(', ') || 'none') + '.');
  }
  return found.name;
}

/** Read-only market list for one or all HIP-3 DEXs. Do not use its indexes to submit orders. */
export async function loadHip3Markets(client: RestClient, requested: string): Promise<PerpMarket[]> {
  const names = requested.toLowerCase() === 'all'
    ? (await client.getPerpDexs()).flatMap((dex) => dex ? [dex.name] : [])
    : [await resolveHip3Dex(client, requested)];
  const result: PerpMarket[] = [];
  for (let i = 0; i < names.length; i += 4) {
    const batch = await Promise.all(names.slice(i, i + 4).map(async (dex) => {
      const [meta, contexts] = await client.getPerpAssetContexts({ dex });
      const markets: PerpMarket[] = [];
      meta.universe.forEach((asset, index) => {
        const context = contexts[index];
        if (context && !asset.isDelisted) markets.push({ index, asset, context });
      });
      return markets;
    }));
    for (const markets of batch) result.push(...markets);
  }
  return result;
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
