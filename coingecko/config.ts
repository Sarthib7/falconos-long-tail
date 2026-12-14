import { CoinGeckoError } from './errors.ts';

export type CoinGeckoApiTier = 'demo' | 'pro' | 'public';

export interface CoinGeckoConfig {
  apiKey: string | null;
  tier: CoinGeckoApiTier;
  baseUrl: string;
  authHeader: string | null;
  timeoutMs: number;
  cacheTtlMs: number;
  maxRetries: number;
  minIntervalMs: number;
}

const DEMO_BASE = 'https://api.coingecko.com/api/v3';
const PRO_BASE = 'https://pro-api.coingecko.com/api/v3';

export interface EnvLike {
  COINGECKO_API_KEY?: string | undefined;
  COINGECKO_API_TIER?: string | undefined;
  COINGECKO_TIMEOUT_MS?: string | undefined;
  COINGECKO_CACHE_TTL_MS?: string | undefined;
}

function parsePositiveInt(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined || raw === '') return fallback;
  if (!/^\d+$/.test(raw)) {
    throw new CoinGeckoError('CONFIG_ERROR', `${name} must be a positive integer`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new CoinGeckoError('CONFIG_ERROR', `${name} must be a positive integer`);
  }
  return value;
}

/**
 * Resolve client config from environment.
 * Keyless public API when COINGECKO_API_KEY is unset.
 * When a key is set, default tier is pro (Analyst+) unless COINGECKO_API_TIER=demo.
 * Never logs or returns the key value.
 */
export function loadCoinGeckoConfig(env: EnvLike = process.env): CoinGeckoConfig {
  const rawKey = env.COINGECKO_API_KEY?.trim() || '';
  const apiKey = rawKey.length > 0 ? rawKey : null;
  const rawTier = (env.COINGECKO_API_TIER || '').trim().toLowerCase();

  let tier: CoinGeckoApiTier;
  if (!apiKey) {
    tier = 'public';
  } else if (rawTier === 'demo') {
    tier = 'demo';
  } else if (rawTier === 'pro' || rawTier === '') {
    // Hackathon Builder Kit: Analyst (pro) keys are the default when a key is present.
    tier = 'pro';
  } else {
    throw new CoinGeckoError(
      'CONFIG_ERROR',
      'COINGECKO_API_TIER must be demo or pro when a key is set',
    );
  }

  const baseUrl = tier === 'pro' ? PRO_BASE : DEMO_BASE;
  const authHeader =
    tier === 'pro' ? 'x-cg-pro-api-key' : tier === 'demo' ? 'x-cg-demo-api-key' : null;

  return {
    apiKey,
    tier,
    baseUrl,
    authHeader,
    timeoutMs: parsePositiveInt(env.COINGECKO_TIMEOUT_MS, 12_000, 'COINGECKO_TIMEOUT_MS'),
    cacheTtlMs: parsePositiveInt(env.COINGECKO_CACHE_TTL_MS, 30_000, 'COINGECKO_CACHE_TTL_MS'),
    maxRetries: 3,
    minIntervalMs: tier === 'public' ? 1_500 : tier === 'demo' ? 800 : 200,
  };
}

export function configSummary(config: CoinGeckoConfig): Record<string, unknown> {
  return {
    tier: config.tier,
    baseUrl: config.baseUrl,
    hasApiKey: Boolean(config.apiKey),
    authHeader: config.authHeader,
    timeoutMs: config.timeoutMs,
    cacheTtlMs: config.cacheTtlMs,
  };
}
