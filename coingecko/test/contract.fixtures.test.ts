import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CoinGeckoClient } from '../client.ts';
import { loadCoinGeckoConfig } from '../config.ts';

const fixturesDir = join(dirname(fileURLToPath(import.meta.url)), '../fixtures');

test('recorded fixtures contain no API keys or auth headers', () => {
  const files = readdirSync(fixturesDir).filter((name) => name.endsWith('.json'));
  assert.ok(files.length >= 5);
  for (const name of files) {
    const text = readFileSync(join(fixturesDir, name), 'utf8');
    assert.doesNotMatch(text, /x-cg-(demo|pro)-api-key/i);
    assert.doesNotMatch(text, /COINGECKO_API_KEY/i);
    assert.doesNotMatch(text, /CG-[A-Za-z0-9]{10,}/);
    JSON.parse(text);
  }
});

test('contract: client parses each recorded fixture shape', async () => {
  const map: Record<string, string> = {
    'simple-price.json': '/simple/price',
    'coin-markets.json': '/coins/markets',
    'coin-by-id.json': '/coins/solana?',
    'onchain-token.json': '/onchain/networks/solana/tokens/',
    'trending.json': '/search/trending',
    'rwas-list.json': '/rwas/list',
  };
  for (const [file, pattern] of Object.entries(map)) {
    const body = JSON.parse(readFileSync(join(fixturesDir, file), 'utf8'));
    const fetchImpl: typeof fetch = async (input) => {
      assert.match(String(input), new RegExp(pattern.replace(/[?*]/g, '\\$&').replace(/\//g, '\\/')));
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    const client = new CoinGeckoClient({
      config: { ...loadCoinGeckoConfig({}), minIntervalMs: 0 },
      fetchImpl,
      sleep: async () => undefined,
    });
    if (file === 'simple-price.json') {
      const prices = await client.simplePrice({ ids: ['solana'] });
      assert.ok(prices.solana);
    } else if (file === 'coin-markets.json') {
      const markets = await client.coinMarkets({ ids: ['solana'] });
      assert.ok(Array.isArray(markets));
    } else if (file === 'coin-by-id.json') {
      const coin = await client.coinById('solana');
      assert.equal((coin as { id: string }).id, 'solana');
    } else if (file === 'onchain-token.json') {
      const token = await client.onchainToken('solana', 'So11111111111111111111111111111111111111112');
      assert.ok(token);
    } else if (file === 'trending.json') {
      const trending = await client.trending();
      assert.ok(trending);
    } else if (file === 'rwas-list.json') {
      const list = await client.tokenizedStocksList();
      assert.ok(Array.isArray(list));
    }
  }
});
