/**
 * Record a ~60-90s fixture-mode demo video plus desktop/mobile screenshots.
 * Never sets COINGECKO_API_KEY. Artifacts land under coingecko/demo/artifacts/.
 *
 * Optional Mesh (Solana read-only tools):
 *   export FALCON_MESH_API_URL=http://127.0.0.1:8791
 *
 *   node coingecko/demo/record-demo.mjs
 */
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, 'artifacts');
const port = Number(process.env.COINGECKO_DEMO_PORT || 8798);
const base = `http://127.0.0.1:${port}`;
const meshUrl = (process.env.FALCON_MESH_API_URL || '').trim();

await mkdir(outDir, { recursive: true });

async function waitReady(url, attempts = 50) {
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
    ...(meshUrl ? { FALCON_MESH_API_URL: meshUrl } : {}),
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

try {
  await waitReady(`${base}/api/meta`);
  const meta = await (await fetch(`${base}/api/meta`)).json();
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    recordVideo: { dir: outDir, size: { width: 1280, height: 800 } },
  });
  const page = await context.newPage();
  const started = Date.now();
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  await delay(2000);

  // 0) MCP client panel: tools/list then falcon_cg_ask (product surface).
  await page.locator('[data-testid="mcp-config"]').waitFor({ state: 'visible' });
  await delay(1200);
  await page.locator('[data-testid="mcp-list"]').click();
  await page.locator('[data-testid="mcp-answer"]').waitFor({ state: 'visible' });
  await delay(3500);
  await page.locator('[data-testid="mcp-ask-call"]').click();
  await page.locator('[data-testid="mcp-answer"]').waitFor({ state: 'visible' });
  await page.locator('[data-testid="attribution"]').scrollIntoViewIfNeeded();
  await delay(4500);

  // 1) Ask UI: JUP vs BONK pre-swap risk compare → cited answer + attribution.
  await page
    .locator('[data-testid="ask-input"]')
    .fill('Is JUP OK to swap 500 dollars into, and how does it compare to BONK?');
  await delay(700);
  await page.locator('[data-testid="ask-run"]').click();
  await page.locator('[data-testid="ask-answer"]').waitFor({ state: 'visible' });
  await page.locator('[data-testid="ask-fixture-banner"]').waitFor({ state: 'visible' });
  await page.locator('[data-testid="header-attribution"]').scrollIntoViewIfNeeded();
  await delay(2000);
  await page.locator('[data-testid="ask-fixture-banner"]').scrollIntoViewIfNeeded();
  await delay(2000);
  await page.locator('[data-testid="ask-api"]').scrollIntoViewIfNeeded();
  await delay(2500);

  // 2) Watch alert
  await page.locator('[data-testid="ask-input"]').fill('watch BONK and WIF for 10% moves');
  await delay(700);
  await page.locator('[data-testid="ask-run"]').click();
  await page.locator('[data-testid="ask-answer"]').waitFor({ state: 'visible' });
  await delay(3500);
  await page.locator('[data-testid="card-watch"]').click();
  await delay(900);
  await page.locator('[data-testid="flow-run"]').click();
  await page.locator('[data-testid="flow-answer"]').waitFor({ state: 'visible' });
  await delay(4500);

  // 3) Fixture Devnet USDC transfer with explorer link (no keys).
  await page.locator('[data-testid="devnet-fixture-run"]').scrollIntoViewIfNeeded();
  await delay(800);
  await page.locator('[data-testid="devnet-fixture-run"]').click();
  await page.locator('[data-testid="devnet-answer"]').waitFor({ state: 'visible' });
  await page.locator('[data-testid="devnet-explorer-link"]').waitFor({ state: 'visible' });
  await delay(5500);
  await page.locator('[data-testid="attribution"]').scrollIntoViewIfNeeded();
  await delay(800);
  await page.screenshot({ path: join(outDir, 'demo-desktop.png'), fullPage: true });

  // Mobile capture in a separate context (no video) for screenshot artifact.
  const mobile = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
  });
  await mobile.goto(base + '/', { waitUntil: 'networkidle' });
  await mobile
    .locator('[data-testid="ask-input"]')
    .fill('Is JUP OK to swap 500 dollars into, and how does it compare to BONK?');
  await mobile.locator('[data-testid="ask-run"]').click();
  await mobile.locator('[data-testid="ask-answer"]').waitFor({ state: 'visible' });
  await mobile.locator('[data-testid="ask-fixture-banner"]').waitFor({ state: 'visible' });
  await delay(1500);
  await mobile.locator('[data-testid="devnet-fixture-run"]').click();
  await mobile.locator('[data-testid="devnet-explorer-link"]').waitFor({ state: 'visible' });
  await delay(1500);
  await mobile.screenshot({ path: join(outDir, 'demo-mobile.png'), fullPage: true });
  await mobile.close();

  const elapsedMs = Date.now() - started;
  // Target ~75–90s of on-screen demo content for the submission video.
  const targetMs = 82_000;
  if (elapsedMs < targetMs) await delay(targetMs - elapsedMs);
  await delay(1200);
  await context.close();
  await browser.close();

  // Playwright names videos by page; rename the newest webm.
  const { readdir, rename, stat } = await import('node:fs/promises');
  const files = (await readdir(outDir)).filter((name) => name.endsWith('.webm'));
  let newest = null;
  let newestMs = 0;
  for (const name of files) {
    const info = await stat(join(outDir, name));
    if (info.mtimeMs > newestMs) {
      newestMs = info.mtimeMs;
      newest = name;
    }
  }
  if (newest && newest !== 'demo-fixture.webm') {
    await rename(join(outDir, newest), join(outDir, 'demo-fixture.webm'));
  }
  console.log(
    JSON.stringify({
      status: 'PASS',
      meshAvailable: Boolean(meta.meshAvailable),
      meshUrl: meshUrl || null,
      artifacts: {
        video: join(outDir, 'demo-fixture.webm'),
        desktop: join(outDir, 'demo-desktop.png'),
        mobile: join(outDir, 'demo-mobile.png'),
      },
    }),
  );
} finally {
  server.kill('SIGTERM');
}
