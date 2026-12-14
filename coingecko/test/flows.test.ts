import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CoinGeckoClient } from '../client.ts';
import { loadCoinGeckoConfig } from '../config.ts';
import { runTokenResearch } from '../flows/research.ts';
import { runWatchlistMonitor } from '../flows/watchlist.ts';
import { runPreswapRiskCheck } from '../flows/risk.ts';
import { COINGECKO_ATTRIBUTION, NOT_FINANCIAL_ADVICE } from '../attribution.ts';
import { dispatchCoinGeckoTool } from '../tools.ts';

const fixtures = join(dirname(fileURLToPath(import.meta.url)), '../fixtures');

function fixture<T = unknown>(name: string): T {
  return JSON.parse(readFileSync(join(fixtures, name), 'utf8')) as T;
}

function clientFor(routes: Record<string, unknown>): CoinGeckoClient {
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    const entry = Object.entries(routes).find(([pattern]) => url.includes(pattern));
    if (!entry) return new Response(JSON.stringify({ error: 'missing' }), { status: 404 });
    return new Response(JSON.stringify(entry[1]), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  return new CoinGeckoClient({
    config: { ...loadCoinGeckoConfig({}), minIntervalMs: 0 },
    fetchImpl,
    sleep: async () => undefined,
    now: () => 1,
  });
}

test('token research report includes market, liquidity, attribution, and disclaimer', async () => {
  const client = clientFor({
    '/coins/solana?': fixture('coin-by-id.json'),
    '/coins/markets': fixture('coin-markets.json'),
    '/onchain/simple/networks/solana/token_price/': fixture('onchain-token-price.json'),
    '/onchain/networks/solana/tokens/So11111111111111111111111111111111111111112/info': {
      data: { attributes: { name: 'Wrapped SOL', symbol: 'SOL' } },
    },
    '/onchain/networks/solana/tokens/': fixture('onchain-token.json'),
  });
  const report = await runTokenResearch(client, {
    coinId: 'solana',
    contractAddress: 'So11111111111111111111111111111111111111112',
  });
  assert.equal(report.kind, 'token_research_report');
  assert.equal(report.attribution, COINGECKO_ATTRIBUTION);
  assert.equal(report.disclaimer, NOT_FINANCIAL_ADVICE);
  assert.equal((report.market as { priceUsd: number }).priceUsd, 148.25);
  assert.ok(((report.liquidity as { poolCount: number }).poolCount) >= 1);
  assert.doesNotMatch(JSON.stringify(report).toLowerCase(), /\bsafe\b/);
  assert.doesNotMatch(JSON.stringify(report).toLowerCase(), /guaranteed|will return|profit/);
});

test('watchlist monitor emits price move alerts from thresholds', async () => {
  const markets = fixture<Array<Record<string, unknown>>>('coin-markets.json');
  markets[0]!.price_change_percentage_24h = -6.5;
  const client = clientFor({
    '/coins/markets': markets,
    '/onchain/simple/networks/solana/token_price/': fixture('onchain-token-price.json'),
  });
  const report = await runWatchlistMonitor(client, {
    items: [{ coinId: 'solana' }],
    priceMovePctThreshold: 5,
  });
  assert.equal(report.kind, 'watchlist_monitor');
  assert.equal(report.attribution, COINGECKO_ATTRIBUTION);
  assert.ok((report.alertCount as number) >= 1);
  const alerts = report.alerts as Array<{ kind: string }>;
  assert.ok(alerts.some((alert) => alert.kind === 'price_move'));
});

test('preswap risk returns structured verdict with reasons', async () => {
  const client = clientFor({
    '/onchain/networks/solana/tokens/': fixture('onchain-token.json'),
    '/coins/markets': fixture('coin-markets.json'),
  });
  const report = await runPreswapRiskCheck(client, {
    contractAddress: 'So11111111111111111111111111111111111111112',
    notionalUsd: 100,
  });
  assert.equal(report.kind, 'preswap_risk_check');
  assert.ok(['LOW_CONCERN', 'ELEVATED', 'HIGH_CONCERN', 'INSUFFICIENT_DATA'].includes(report.verdict as string));
  assert.equal(typeof report.score, 'number');
  assert.ok(Array.isArray(report.flags));
  assert.equal(report.attribution, COINGECKO_ATTRIBUTION);
  assert.match(String(report.disclaimer), /Not financial advice/);
  assert.doesNotMatch(JSON.stringify(report).toLowerCase(), /\bsafe\b/);
});

test('tool dispatch wraps simple price with attribution', async () => {
  const client = clientFor({ '/simple/price': fixture('simple-price.json') });
  const result = await dispatchCoinGeckoTool('falcon_cg_simple_price', { ids: 'solana' }, client);
  assert.equal(result.kind, 'simple_price');
  assert.equal(result.attribution, COINGECKO_ATTRIBUTION);
});

test('token research refuses mismatched coinId when mint is present', async () => {
  const jupMint = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
  const solMarkets = fixture<Array<Record<string, unknown>>>('coin-markets.json');
  const client = clientFor({
    '/coins/solana?': fixture('coin-by-id.json'),
    '/coins/markets': solMarkets,
    '/onchain/simple/networks/solana/token_price/': {
      data: {
        attributes: {
          token_prices: { [jupMint]: '0.82' },
          h24_price_change_percentage: { [jupMint]: '1.2' },
          market_cap_usd: { [jupMint]: '2450000000' },
        },
      },
    },
    '/onchain/networks/solana/tokens/': {
      data: {
        attributes: {
          name: 'Jupiter',
          symbol: 'JUP',
          address: jupMint,
          coingecko_coin_id: 'jupiter-exchange-solana',
          price_usd: '0.82',
          total_reserve_in_usd: '125000000',
          volume_usd: { h24: '180000000' },
        },
        relationships: { top_pools: { data: [] } },
      },
    },
  });
  const report = await runTokenResearch(client, {
    coinId: 'solana',
    contractAddress: jupMint,
  });
  assert.equal(report.kind, 'token_research_report');
  const identity = report.identity as { id?: string | null; symbol?: string | null };
  assert.equal(identity.id, 'jupiter-exchange-solana');
  assert.equal(String(identity.symbol || '').toLowerCase(), 'jup');
  assert.match(String((report.gaps as string[] | undefined)?.join(' ') || ''), /ignored coinId solana/i);
  // Must not attach SOL markets volume to the JUP mint identity.
  const market = report.market as { volumeH24Usd?: number | null };
  const solVolume = solMarkets[0]?.total_volume;
  if (typeof solVolume === 'number') {
    assert.notEqual(market.volumeH24Usd, solVolume);
  }
});

test('watchlist refuses mismatched coinId when mint is present', async () => {
  const jupMint = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
  const solMarkets = fixture<Array<Record<string, unknown>>>('coin-markets.json');
  const client = clientFor({
    '/coins/markets': solMarkets,
    '/onchain/simple/networks/solana/token_price/': {
      data: {
        attributes: {
          token_prices: { [jupMint]: '0.82' },
          h24_price_change_percentage: { [jupMint]: '1.2' },
        },
      },
    },
    '/onchain/networks/solana/tokens/': {
      data: {
        attributes: {
          name: 'Jupiter',
          symbol: 'JUP',
          address: jupMint,
          coingecko_coin_id: 'jupiter-exchange-solana',
          price_usd: '0.82',
          total_reserve_in_usd: '125000000',
        },
        relationships: { top_pools: { data: [] } },
      },
    },
  });
  const report = await runWatchlistMonitor(client, {
    items: [{ coinId: 'solana', contractAddress: jupMint }],
    priceMovePctThreshold: 50,
  });
  const observations = report.observations as Array<Record<string, unknown>>;
  assert.equal(observations.length, 1);
  assert.equal(observations[0]?.coinId, 'jupiter-exchange-solana');
  assert.equal(observations[0]?.priceUsd, 0.82);
  assert.equal(observations[0]?.liquidityUsd, 125_000_000);
  assert.notEqual(observations[0]?.priceUsd, solMarkets[0]?.current_price);
  const gaps = observations[0]?.gaps as string[] | undefined;
  assert.match(String(gaps?.join(' ') || ''), /ignored coinId solana/i);
});

test('preswap risk metrics keep signed 24h price change for citations', async () => {
  const jupMint = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
  const client = clientFor({
    '/coins/markets': [],
    '/onchain/networks/solana/tokens/': {
      data: {
        attributes: {
          name: 'Jupiter',
          symbol: 'JUP',
          address: jupMint,
          coingecko_coin_id: 'jupiter-exchange-solana',
          price_usd: '0.82',
          total_reserve_in_usd: '125000000',
          volume_usd: { h24: '180000000' },
        },
        relationships: { top_pools: { data: [{ type: 'pool', id: 'p1' }] } },
      },
      included: [
        {
          type: 'pool',
          attributes: {
            reserve_in_usd: '100000000',
            pool_created_at: '2024-01-15T00:00:00Z',
            volume_usd: { h24: '50000000' },
            price_change_percentage: { h24: '-2.12', h1: '-0.4' },
          },
        },
      ],
    },
  });
  const report = await runPreswapRiskCheck(client, {
    contractAddress: jupMint,
    notionalUsd: 500,
  });
  const metrics = report.metrics as {
    changeH24Pct?: number | null;
    changeH1Pct?: number | null;
    absChangeH24Pct?: number | null;
    absChangeH1Pct?: number | null;
  };
  assert.equal(metrics.changeH24Pct, -2.12);
  assert.equal(metrics.changeH1Pct, -0.4);
  assert.equal(metrics.absChangeH24Pct, 2.12);
  assert.equal(metrics.absChangeH1Pct, 0.4);
  const { buildCitedFacts, formatPct } = await import('../flows/cited-facts.ts');
  const facts = buildCitedFacts([report as Record<string, unknown>], { notionalUsd: 500 });
  const change = facts.find((f) => f.key === 'jup.onchain.change_24h_pct');
  assert.ok(change);
  assert.equal(change!.value, -2.12);
  assert.equal(change!.window, '24h');
  assert.match(change!.display, new RegExp(formatPct(-2.12).replace('+', '\\+')));
  const change1h = facts.find((f) => f.key === 'jup.onchain.change_1h_pct');
  assert.ok(change1h);
  assert.equal(change1h!.window, '1h');
  assert.equal(change1h!.value, -0.4);
});

test('preswap risk query coinId follows onchain mint, not a mismatched request', async () => {
  const jupMint = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
  const solMarkets = fixture<Array<Record<string, unknown>>>('coin-markets.json');
  const client = clientFor({
    '/coins/markets': solMarkets,
    '/onchain/networks/solana/tokens/': {
      data: {
        attributes: {
          name: 'Jupiter',
          symbol: 'JUP',
          address: jupMint,
          coingecko_coin_id: 'jupiter-exchange-solana',
          price_usd: '0.82',
          total_reserve_in_usd: '125000000',
          volume_usd: { h24: '180000000' },
        },
        relationships: { top_pools: { data: [] } },
      },
      included: [
        {
          type: 'pool',
          attributes: {
            reserve_in_usd: '100000000',
            pool_created_at: '2024-01-15T00:00:00Z',
            volume_usd: { h24: '50000000' },
            price_change_percentage: { h24: '1.2', h1: '0.1' },
          },
        },
      ],
    },
  });
  const report = await runPreswapRiskCheck(client, {
    coinId: 'solana',
    contractAddress: jupMint,
    notionalUsd: 500,
  });
  const query = report.query as { coinId?: string | null; requestedCoinId?: string | null };
  assert.equal(query.coinId, 'jupiter-exchange-solana');
  assert.equal(query.requestedCoinId, 'solana');
  assert.equal((report.identity as { id?: string | null }).id, 'jupiter-exchange-solana');
  assert.match(String((report.gaps as string[] | undefined)?.join(' ') || ''), /ignored coinId solana/i);
});
