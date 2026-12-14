import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));

test('demo HTML never embeds API key placeholders or env var values for Coingecko keys', async () => {
  const html = await readFile(join(here, '../demo/index.html'), 'utf8');
  assert.doesNotMatch(html, /COINGECKO_API_KEY\s*=/);
  assert.doesNotMatch(html, /FALCON_LLM_API_KEY/);
  assert.doesNotMatch(html, /x-cg-pro-api-key/i);
  assert.doesNotMatch(html, /CG-[A-Za-z0-9]{8,}/);
  // Live mode may be requested, but the key stays server-side.
  assert.match(html, /data-testid="mode-toggle"/);
  assert.match(html, /liveAvailable|serverAllowsLive|liveMode/);
  // Live ask prefers LLM when configured; never hardcodes heuristic-only live mode.
  assert.match(html, /serverAllowsLlm \? 'llm' : 'heuristic'/);
  assert.match(html, /data-testid="ask-planner"/);
  assert.match(html, /plannerMode/);
  assert.match(html, /data-testid="ask-fixture-banner"/);
  assert.match(html, /data-testid="header-attribution"/);
  assert.match(html, /illustrative fixture data \(not live CoinGecko responses\)/);
  // Default UI mode follows server live availability (key present → live).
  assert.match(html, /liveMode = Boolean\(serverAllowsLive\)/);
  assert.match(html, /header\.textContent = FIXTURE_ATTR/);
  assert.match(html, /modeAttributionLabel/);
});

test('demo server module defaults to live when key is set', async () => {
  const previous = process.env['COINGECKO_API_KEY'];
  const previousMode = process.env.COINGECKO_DEMO_MODE;
  try {
    delete process.env['COINGECKO_API_KEY'];
    delete process.env.COINGECKO_DEMO_MODE;
    const { demoMode } = await import(`../demo/server.ts?round11=${Date.now()}`);
    assert.equal(demoMode(), 'fixture');

    process.env.COINGECKO_DEMO_MODE = 'live';
    assert.equal(demoMode(), 'fixture'); // live requested but no key

    process.env['COINGECKO_API_KEY'] = 'test-not-a-real-key';
    delete process.env.COINGECKO_DEMO_MODE;
    assert.equal(demoMode(), 'live'); // key present → default live

    process.env.COINGECKO_DEMO_MODE = 'fixture';
    assert.equal(demoMode(), 'fixture'); // explicit fixture wins
  } finally {
    if (previous === undefined) delete process.env['COINGECKO_API_KEY'];
    else process.env['COINGECKO_API_KEY'] = previous;
    if (previousMode === undefined) delete process.env.COINGECKO_DEMO_MODE;
    else process.env.COINGECKO_DEMO_MODE = previousMode;
  }
});

test('cli research --offline returns fixture attribution and banner', async () => {
  const { main } = await import('../cli.ts');
  let out = '';
  let err = '';
  const prevOut = process.stdout.write;
  const prevErr = process.stderr.write;
  process.stdout.write = ((chunk: string | Uint8Array) => {
    out += String(chunk);
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    err += String(chunk);
    return true;
  }) as typeof process.stderr.write;
  try {
    const code = await main(['research', '--coin-id', 'solana', '--offline']);
    assert.equal(code, 0);
    assert.match(err, /Demo fixture data, not live CoinGecko data/);
    assert.match(out, /Not live data/);
    assert.doesNotMatch(out, /Data by Coingecko API/);
  } finally {
    process.stdout.write = prevOut;
    process.stderr.write = prevErr;
  }
});
