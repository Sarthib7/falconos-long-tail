/**
 * Round 12: no fixture number may ever sit next to "Data by Coingecko API".
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FIXTURE_ATTRIBUTION, FIXTURE_DATA_BANNER, COINGECKO_ATTRIBUTION } from '../attribution.ts';
import { sealAskAnswer, runAskAgent } from '../flows/ask.ts';
import { handleFlow, demoMode } from '../demo/server.ts';
import { handleMcpMessage } from '../mcp-stdio.ts';
import { main as cliMain } from '../cli.ts';

const here = dirname(fileURLToPath(import.meta.url));
const LIVE_ATTR = COINGECKO_ATTRIBUTION;

function assertNoLiveCoinGeckoAttr(text: string, label: string): void {
  assert.doesNotMatch(text, /Data by Coingecko API/, label);
}

test('fixture surfaces never claim Data by Coingecko API; live seal still does', async () => {
  const html = await readFile(join(here, '../demo/index.html'), 'utf8');
  assert.match(html, /data-testid="ask-fixture-banner"/);
  assert.match(html, /data-testid="header-attribution"/);
  assert.match(html, /FIXTURE_ATTR|Fixture shapes modelled on the CoinGecko API/);
  assert.match(html, /header\.textContent = FIXTURE_ATTR/);

  const previousKey = process.env['COINGECKO_API_KEY'];
  const previousMode = process.env.COINGECKO_DEMO_MODE;
  try {
    delete process.env['COINGECKO_API_KEY'];
    process.env.COINGECKO_DEMO_MODE = 'fixture';
    assert.equal(demoMode(), 'fixture');

    // /api/meta fixture attribution is covered via demoMode + handleFlow parity;
    // smoke hits the live HTTP route. Keep the mode contract here:
    assert.equal(demoMode(), 'fixture');

    for (const flow of ['research', 'watch', 'risk'] as const) {
      const result = await handleFlow(flow, { offline: true }, true);
      assert.equal(result.dataMode, 'fixture');
      assert.equal(result.attribution, FIXTURE_ATTRIBUTION);
      assertNoLiveCoinGeckoAttr(JSON.stringify(result), `flow ${flow}`);
    }

    const ask = await runAskAgent(null, {
      question: 'is JUP OK to swap 500 dollars into?',
      offline: true,
      mode: 'fixture',
    });
    assert.equal(ask.dataMode, 'fixture');
    assert.equal(ask.attribution, FIXTURE_ATTRIBUTION);
    assert.match(String(ask.answer), new RegExp(FIXTURE_DATA_BANNER.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assertNoLiveCoinGeckoAttr(String(ask.answer), 'ask answer');
    assertNoLiveCoinGeckoAttr(JSON.stringify(ask), 'ask payload');
    for (const row of ask.toolResults as Array<{ attribution?: string }>) {
      assert.equal(row.attribution, FIXTURE_ATTRIBUTION);
    }

    const mcp = await handleMcpMessage({
      jsonrpc: '2.0',
      id: 12,
      method: 'tools/call',
      params: {
        name: 'falcon_cg_ask',
        arguments: {
          question: 'compare JUP and BONK',
          offline: true,
          mode: 'fixture',
        },
      },
    });
    const structured = (mcp?.result as { structuredContent: Record<string, unknown> }).structuredContent;
    assert.equal(structured.dataMode, 'fixture');
    assert.equal(structured.attribution, FIXTURE_ATTRIBUTION);
    assertNoLiveCoinGeckoAttr(JSON.stringify(structured), 'mcp structuredContent');

    let cliOut = '';
    let cliErr = '';
    const prevStdout = process.stdout.write;
    const prevStderr = process.stderr.write;
    process.stdout.write = ((chunk: string | Uint8Array) => {
      cliOut += String(chunk);
      return true;
    }) as typeof process.stdout.write;
    process.stderr.write = ((chunk: string | Uint8Array) => {
      cliErr += String(chunk);
      return true;
    }) as typeof process.stderr.write;
    try {
      const code = await cliMain(['demo']);
      assert.equal(code, 0);
    } finally {
      process.stdout.write = prevStdout;
      process.stderr.write = prevStderr;
    }
    assert.match(cliErr, /Demo fixture data, not live CoinGecko data/);
    assert.match(cliErr, /Not live data/);
    assert.match(cliOut, /Fixture shapes modelled on the CoinGecko API/);
    assertNoLiveCoinGeckoAttr(cliOut, 'cli demo stdout');
    assertNoLiveCoinGeckoAttr(cliErr, 'cli demo stderr');
  } finally {
    if (previousKey === undefined) delete process.env['COINGECKO_API_KEY'];
    else process.env['COINGECKO_API_KEY'] = previousKey;
    if (previousMode === undefined) delete process.env.COINGECKO_DEMO_MODE;
    else process.env.COINGECKO_DEMO_MODE = previousMode;
  }

  const live = sealAskAnswer('### Facts\n- live row', 'live');
  assert.match(live, new RegExp(LIVE_ATTR));
  assert.doesNotMatch(live, /Demo fixture data/);
});
