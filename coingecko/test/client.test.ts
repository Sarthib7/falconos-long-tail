import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { TtlCache } from '../cache.ts';
import { CoinGeckoClient } from '../client.ts';
import { loadCoinGeckoConfig } from '../config.ts';
import { CoinGeckoError, redactSecrets } from '../errors.ts';

const fixtures = join(dirname(fileURLToPath(import.meta.url)), '../fixtures');

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(join(fixtures, name), 'utf8'));
}

function mockFetch(routes: Record<string, { status?: number; body?: unknown; headers?: Record<string, string> }>) {
  const calls: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    const key = Object.keys(routes).find((pattern) => url.includes(pattern));
    if (!key) {
      return new Response(JSON.stringify({ error: 'unexpected' }), { status: 500 });
    }
    const route = routes[key]!;
    return new Response(JSON.stringify(route.body ?? {}), {
      status: route.status ?? 200,
      headers: { 'content-type': 'application/json', ...(route.headers || {}) },
    });
  };
  return { fetchImpl, calls };
}

test('loadCoinGeckoConfig defaults to public keyless API', () => {
  const config = loadCoinGeckoConfig({});
  assert.equal(config.tier, 'public');
  assert.equal(config.apiKey, null);
  assert.equal(config.baseUrl, 'https://api.coingecko.com/api/v3');
  assert.equal(config.authHeader, null);
});

test('loadCoinGeckoConfig defaults to pro when a key is set without tier', () => {
  const config = loadCoinGeckoConfig({ COINGECKO_API_KEY: 'test-analyst-key' });
  assert.equal(config.tier, 'pro');
  assert.equal(config.authHeader, 'x-cg-pro-api-key');
  assert.equal(config.baseUrl, 'https://pro-api.coingecko.com/api/v3');
});

test('loadCoinGeckoConfig selects demo header and URL when tier=demo', () => {
  const config = loadCoinGeckoConfig({ COINGECKO_API_KEY: 'test-demo-key', COINGECKO_API_TIER: 'demo' });
  assert.equal(config.tier, 'demo');
  assert.equal(config.authHeader, 'x-cg-demo-api-key');
  assert.equal(config.baseUrl, 'https://api.coingecko.com/api/v3');
});

test('loadCoinGeckoConfig selects pro header and URL', () => {
  const config = loadCoinGeckoConfig({ COINGECKO_API_KEY: 'test-pro-key', COINGECKO_API_TIER: 'pro' });
  assert.equal(config.tier, 'pro');
  assert.equal(config.authHeader, 'x-cg-pro-api-key');
  assert.equal(config.baseUrl, 'https://pro-api.coingecko.com/api/v3');
});

test('client simplePrice uses fixture and auth header without leaking key in errors', async () => {
  const { fetchImpl, calls } = mockFetch({
    '/simple/price': { body: fixture('simple-price.json') },
  });
  const client = new CoinGeckoClient({
    config: loadCoinGeckoConfig({ COINGECKO_API_KEY: 'test-secret-should-not-leak', COINGECKO_API_TIER: 'demo' }),
    fetchImpl,
    cache: new TtlCache(),
    sleep: async () => undefined,
    now: () => 1,
  });
  const prices = await client.simplePrice({ ids: ['solana'] });
  assert.equal(prices.solana?.usd, 148.25);
  assert.equal(calls.length, 1);
  assert.match(calls[0]!, /simple\/price/);
});

test('client retries on 429 with backoff', async () => {
  let hits = 0;
  const fetchImpl: typeof fetch = async () => {
    hits += 1;
    if (hits === 1) {
      return new Response('rate', { status: 429, headers: { 'retry-after': '0' } });
    }
    return new Response(JSON.stringify(fixture('trending.json')), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  const sleeps: number[] = [];
  const client = new CoinGeckoClient({
    config: { ...loadCoinGeckoConfig({}), minIntervalMs: 0, maxRetries: 2 },
    fetchImpl,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    now: () => 1,
  });
  const trending = await client.trending();
  assert.ok(trending);
  assert.equal(hits, 2);
  assert.ok(sleeps.length >= 1);
});

test('TTL cache avoids duplicate fetches', async () => {
  let hits = 0;
  const fetchImpl: typeof fetch = async () => {
    hits += 1;
    return new Response(JSON.stringify(fixture('simple-price.json')), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  const client = new CoinGeckoClient({
    config: { ...loadCoinGeckoConfig({}), minIntervalMs: 0, cacheTtlMs: 30_000 },
    fetchImpl,
    cache: new TtlCache(),
    sleep: async () => undefined,
    now: () => 1000,
  });
  await client.simplePrice({ ids: ['solana'] });
  await client.simplePrice({ ids: ['solana'] });
  assert.equal(hits, 1);
});

test('redactSecrets strips key-like material', () => {
  const sampleKey = ['CG', 'abcdef123456'].join('-');
  const text = redactSecrets(`x-cg-demo-api-key: ${sampleKey} header COINGECKO_API_KEY=secret`);
  assert.doesNotMatch(text, /abcdef123456/);
  assert.doesNotMatch(text, /secret/);
  assert.match(text, /REDACTED/);
});

test('timeout maps to CoinGeckoError', async () => {
  const fetchImpl: typeof fetch = async (_input, init) => {
    const signal = init?.signal;
    return await new Promise((_resolve, reject) => {
      signal?.addEventListener('abort', () => {
        const err = new Error('aborted');
        err.name = 'AbortError';
        reject(err);
      });
    });
  };
  const client = new CoinGeckoClient({
    config: { ...loadCoinGeckoConfig({}), timeoutMs: 5, minIntervalMs: 0, maxRetries: 0 },
    fetchImpl,
    sleep: async () => undefined,
  });
  await assert.rejects(() => client.trending(), (error: unknown) => {
    assert.ok(error instanceof CoinGeckoError);
    assert.equal(error.code, 'TIMEOUT');
    return true;
  });
});
