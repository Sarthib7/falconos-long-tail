/**
 * Playwright smoke for the Coingecko demo page in fixture mode (no API key).
 *   COINGECKO_DEMO_MODE=fixture node coingecko/demo/playwright.smoke.mjs
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.COINGECKO_DEMO_PORT || 8799);
const base = `http://127.0.0.1:${port}`;

async function waitReady(url, attempts = 40) {
  for (let i = 0; i < attempts; i += 1) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await delay(150);
  }
  throw new Error(`demo server did not become ready at ${url}`);
}

const server = spawn(process.execPath, [join(here, 'server.ts')], {
  env: {
    ...process.env,
    COINGECKO_DEMO_MODE: 'fixture',
    COINGECKO_DEMO_PORT: String(port),
    COINGECKO_API_KEY: '',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let failed = false;
try {
  await waitReady(`${base}/api/meta`);
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  const attr = await page.locator('[data-testid="attribution"]').innerText();
  assert.match(attr, /Not live data/i);
  assert.match(attr, /Fixture shapes modelled on the CoinGecko API/i);
  assert.doesNotMatch(attr, /Data by Coingecko API/i);
  const meta = await (await fetch(`${base}/api/meta`)).json();
  assert.equal(meta.mode, 'fixture');
  assert.match(String(meta.attribution || ''), /Not live data/i);
  assert.doesNotMatch(String(meta.attribution || ''), /Data by Coingecko API/);

  await page.locator('[data-testid="mcp-list"]').click();
  await page.locator('[data-testid="mcp-answer"]').waitFor({ state: 'visible' });
  assert.match(await page.locator('[data-testid="mcp-answer"]').innerText(), /falcon_cg_ask/);
  await page.locator('[data-testid="mcp-ask-call"]').click();
  await page.locator('[data-testid="mcp-answer"]').waitFor({ state: 'visible' });
  const mcpText = await page.locator('[data-testid="mcp-answer"]').innerText();
  assert.match(mcpText, /falcon_cg_|LOW_CONCERN|ask_answer|BONK|JUP/i);
  assert.match(mcpText, /Not live data|Demo fixture data/i);
  assert.doesNotMatch(mcpText, /Data by Coingecko API/);

  await page
    .locator('[data-testid="ask-input"]')
    .fill('Is JUP OK to swap 500 dollars into, and how does it compare to BONK?');
  await page.locator('[data-testid="ask-run"]').click();
  await page.locator('[data-testid="ask-answer"]').waitFor({ state: 'visible' });
  await page.locator('[data-testid="ask-fixture-banner"]').waitFor({ state: 'visible' });
  const answer = await page.locator('[data-testid="ask-answer"]').innerText();
  assert.match(answer, /Pre-swap|LOW_CONCERN|verdict|BONK|JUP|### Facts/i);
  assert.match(answer, /Demo fixture data, not live CoinGecko data/i);
  assert.match(answer, /Not live data/i);
  assert.doesNotMatch(answer, /Data by Coingecko API/);
  assert.match(await page.locator('[data-testid="attribution"]').innerText(), /Not live data/i);
  assert.doesNotMatch(await page.locator('[data-testid="attribution"]').innerText(), /Data by Coingecko API/i);
  await page.locator('[data-testid="ask-api"]').waitFor({ state: 'visible' });
  const apiText = await page.locator('[data-testid="ask-api"]').innerText();
  assert.match(apiText, /falcon_cg_/);

  await page.locator('[data-testid="card-watch"]').click();
  await page.locator('[data-testid="flow-run"]').click();
  await page.locator('[data-testid="flow-answer"]').waitFor({ state: 'visible' });
  const flowText = await page.locator('[data-testid="flow-answer"]').innerText();
  assert.match(flowText, /Not live data|Fixture shapes/i);
  assert.doesNotMatch(flowText, /Data by Coingecko API/);

  await page.locator('[data-testid="devnet-fixture-run"]').click();
  await page.locator('[data-testid="devnet-explorer-link"]').waitFor({ state: 'visible' });
  assert.match(await page.locator('[data-testid="devnet-explorer-link"]').getAttribute('href') || '', /explorer\.solana\.com/);
  const devnetStatus = await page.locator('[data-testid="devnet-status"]').innerText();
  assert.match(devnetStatus, /Not live data/i);
  assert.doesNotMatch(devnetStatus, /Data by Coingecko API/);
  assert.doesNotMatch(await page.content(), /CG-[A-Za-z0-9]{8,}/);
  assert.doesNotMatch(await page.content(), /sk-[A-Za-z0-9]{20,}/);
  await browser.close();
  console.log('coingecko demo playwright smoke: PASS');
} catch (error) {
  failed = true;
  console.error(error);
} finally {
  server.kill('SIGTERM');
}
process.exitCode = failed ? 1 : 0;
