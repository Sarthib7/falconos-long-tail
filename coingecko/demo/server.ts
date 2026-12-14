/**
 * Local demo server for the Coingecko Long Tail agent.
 * Defaults to fixture mode (no API key). Live mode only when COINGECKO_DEMO_MODE=live
 * and COINGECKO_API_KEY is set.
 *
 *   COINGECKO_DEMO_MODE=fixture node coingecko/demo/server.ts
 *   Open http://127.0.0.1:8788/
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { createCoinGeckoClient } from '../client.ts';
import { runAskAgent } from '../flows/ask.ts';
import { runTokenResearch } from '../flows/research.ts';
import { runWatchlistMonitor } from '../flows/watchlist.ts';
import { runPreswapRiskCheck } from '../flows/risk.ts';
import {
  COINGECKO_ATTRIBUTION,
  COINGECKO_API_URL,
  FIXTURE_ATTRIBUTION,
  NOT_FINANCIAL_ADVICE,
} from '../attribution.ts';
import { redactSecrets } from '../errors.ts';
import { rejectHostHeader } from '../loopback-guard.ts';

const here = dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.COINGECKO_DEMO_PORT || 8788);
const configuredHost = (process.env.COINGECKO_DEMO_HOST || '').trim() || null;

function demoMode(): 'fixture' | 'live' {
  const raw = (process.env.COINGECKO_DEMO_MODE || '').trim().toLowerCase();
  const hasKey = Boolean(process.env.COINGECKO_API_KEY?.trim());
  // Explicit fixture always wins; otherwise default to live when a key is present.
  if (raw === 'fixture') return 'fixture';
  if (raw === 'live') return hasKey ? 'live' : 'fixture';
  return hasKey ? 'live' : 'fixture';
}

const FLOW_API_CALLS: Record<string, Array<Record<string, unknown>>> = {
  research: [
    {
      tool: 'falcon_cg_token_research',
      endpoint: 'composed: onchain token_price/token/pools + coins/markets|contract',
      feeds: ['identity', 'market', 'liquidity', 'pools'],
      reason: 'Token research report composition',
      args: {},
    },
  ],
  watch: [
    {
      tool: 'falcon_cg_watchlist_monitor',
      endpoint: 'composed: simple/price or onchain token_price',
      feeds: ['alerts', 'priceUsd', 'changeH24Pct', 'liquidity'],
      reason: 'Watchlist threshold monitor',
      args: {},
    },
  ],
  risk: [
    {
      tool: 'falcon_cg_preswap_risk',
      endpoint: 'composed: onchain pools/token_price (+ optional markets)',
      feeds: ['verdict', 'score', 'flags', 'liquidity', 'volatility'],
      reason: 'Pre-swap observational risk check',
      args: {},
    },
  ],
};

async function readJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, 'utf8'));
}

async function handleFlow(
  flow: string,
  body: Record<string, unknown>,
  forceOffline: boolean,
): Promise<Record<string, unknown>> {
  const offline = forceOffline || body.offline === true || demoMode() === 'fixture';
  if (offline) {
    const bundle = (await readJson(join(here, '../fixtures/demo-bundle.json'))) as Record<
      string,
      Record<string, unknown>
    >;
    const key = flow === 'watch' ? 'watchlist' : flow === 'risk' ? 'risk' : 'research';
    return {
      ...bundle[key],
      attribution: FIXTURE_ATTRIBUTION,
      attributionUrl: COINGECKO_API_URL,
      disclaimer: NOT_FINANCIAL_ADVICE,
      mode: 'fixture',
      dataMode: 'fixture',
      apiCalls: FLOW_API_CALLS[flow] ?? [],
    };
  }

  const client = createCoinGeckoClient();
  let result: Record<string, unknown>;
  if (flow === 'research') {
    result = await runTokenResearch(client, {
      coinId: typeof body.coinId === 'string' ? body.coinId : undefined,
      contractAddress: typeof body.contractAddress === 'string' ? body.contractAddress : undefined,
    });
  } else if (flow === 'watch') {
    result = await runWatchlistMonitor(client, {
      items: [
        {
          coinId: typeof body.coinId === 'string' ? body.coinId : undefined,
          contractAddress: typeof body.contractAddress === 'string' ? body.contractAddress : undefined,
        },
      ],
      priceMovePctThreshold:
        typeof body.priceMovePctThreshold === 'number' ? body.priceMovePctThreshold : undefined,
    });
  } else if (flow === 'risk') {
    result = await runPreswapRiskCheck(client, {
      contractAddress: String(body.contractAddress || ''),
      notionalUsd: typeof body.notionalUsd === 'number' ? body.notionalUsd : undefined,
      coinId: typeof body.coinId === 'string' ? body.coinId : undefined,
    });
  } else {
    return { error: { code: 'NOT_FOUND', message: 'Unknown flow' }, attribution: COINGECKO_ATTRIBUTION };
  }
  return {
    ...result,
    mode: 'live',
    apiCalls: FLOW_API_CALLS[flow] ?? [],
  };
}

async function handleAsk(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const offline = body.offline === true || demoMode() === 'fixture' || body.mode === 'fixture';
  const question = typeof body.question === 'string' ? body.question : '';
  const client = offline ? null : createCoinGeckoClient();
  // Leave mode undefined in live mode so resolvePlannerMode() can pick llm when FALCON_LLM_* are set.
  // Codex is never accepted on the demo HTTP route (public/remote).
  const mode =
    offline
      ? 'fixture'
      : body.mode === 'llm' || body.mode === 'heuristic' || body.mode === 'fixture'
        ? body.mode
        : undefined;
  return runAskAgent(client, {
    question,
    offline,
    mode,
    allowCodex: false,
  });
}

async function readBody(req: import('node:http').IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
}

// Relay binding: /api/devnet/submit may only broadcast bytes whose instructions
// exactly match a transfer this server prepared AFTER the risk gate passed.
// Amount, mint, and recipient are bound by construction — nothing else relays.
const RELAY_BINDING_TTL_MS = 10 * 60 * 1000;
const relayBindings = new Map<string, { preparedAtMs: number }>();

function sweepRelayBindings(nowMs: number): void {
  for (const [key, value] of relayBindings) {
    if (nowMs - value.preparedAtMs > RELAY_BINDING_TTL_MS) relayBindings.delete(key);
  }
}

/** Structural equality of compiled legacy transaction instructions. */
function transactionInstructionsEqual(a: any, b: any): boolean {
  if (a.instructions.length !== b.instructions.length) return false;
  for (let i = 0; i < a.instructions.length; i += 1) {
    const ia = a.instructions[i];
    const ib = b.instructions[i];
    if (ia.programId.toBase58() !== ib.programId.toBase58()) return false;
    if (ia.keys.length !== ib.keys.length) return false;
    for (let k = 0; k < ia.keys.length; k += 1) {
      const ka = ia.keys[k];
      const kb = ib.keys[k];
      if (
        ka.pubkey.toBase58() !== kb.pubkey.toBase58() ||
        ka.isSigner !== kb.isSigner ||
        ka.isWritable !== kb.isWritable
      ) {
        return false;
      }
    }
    if (!Buffer.from(ia.data).equals(Buffer.from(ib.data))) return false;
  }
  return true;
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://127.0.0.1:${port}`);
  const hostReject = rejectHostHeader(req.headers.host, port, configuredHost);
  if (hostReject) {
    res.writeHead(403, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: { code: 'BAD_HOST', message: hostReject } }));
    return;
  }
  // Loopback-only listener: refuse browser cross-origin calls (DNS rebinding /
  // drive-by POSTs from arbitrary web pages). No Origin header = curl/agent use, fine.
  const origin = req.headers.origin;
  if (origin && !/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(String(origin))) {
    res.writeHead(403, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: { code: 'BAD_ORIGIN', message: 'loopback listener refuses cross-origin browser calls' } }));
    return;
  }
  try {
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      const html = await readFile(join(here, 'index.html'));
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/meta') {
      const privyAppId = (process.env.PRIVY_APP_ID || process.env.VITE_PRIVY_APP_ID || '').trim();
      const privyEnabled =
        Boolean(privyAppId) &&
        (process.env.COINGECKO_DEMO_PRIVY || '').trim() !== '0' &&
        (process.env.COINGECKO_DEMO_PRIVY || '').trim().toLowerCase() !== 'false';
      const { loadLlmConfig, llmConfigSummary } = await import('../llm.ts');
      const llm = loadLlmConfig();
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      const mode = demoMode();
      res.end(
        JSON.stringify({
          mode,
          dataMode: mode,
          // Never include API keys. Only advertise whether the server can use them.
          liveAvailable: Boolean(process.env.COINGECKO_API_KEY?.trim()),
          meshAvailable: Boolean(process.env.FALCON_MESH_API_URL?.trim()),
          // OpenAI-compatible planner availability (no key material).
          llmAvailable: Boolean(llm),
          llm: llmConfigSummary(llm),
          // Public Privy app id only — never a Privy secret.
          privyEnabled,
          privyAppId: privyEnabled ? privyAppId : null,
          attribution: mode === 'fixture' ? FIXTURE_ATTRIBUTION : COINGECKO_ATTRIBUTION,
          attributionUrl: COINGECKO_API_URL,
          disclaimer: NOT_FINANCIAL_ADVICE,
        }),
      );
      return;
    }
    if (req.method === 'GET' && url.pathname === '/privy/privy-panel.js') {
      try {
        const js = await readFile(join(here, 'privy/dist/privy-panel.js'));
        res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' });
        res.end(js);
      } catch {
        res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' });
        res.end('console.info("[coingecko-demo] Privy panel bundle missing — run npm run coingecko:demo:build-privy");');
      }
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/ask') {
      const body = await readBody(req);
      const result = await handleAsk(body);
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(result));
      return;
    }
    // Local MCP JSON-RPC surface for the demo "MCP client" panel (same tools as npm run coingecko:mcp).
    if (req.method === 'POST' && url.pathname === '/mcp') {
      const { handleMcpMessage } = await import('../mcp-stdio.ts');
      const body = await readBody(req);
      const response = await handleMcpMessage(body);
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(response ?? { jsonrpc: '2.0', id: body.id ?? null, result: {} }));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/mcp/config') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          stdioCommand: 'npm run coingecko:mcp',
          httpUrl: 'http://127.0.0.1:8793/mcp',
          demoMcpPath: '/mcp',
          docs: 'coingecko/MCP.md',
          claudeDesktop: {
            mcpServers: {
              'falcon-coingecko': {
                command: 'node',
                args: ['coingecko/mcp-stdio.ts'],
                env: { COINGECKO_ASK_MODE: 'heuristic' },
              },
            },
          },
          cursor: {
            mcpServers: {
              'falcon-coingecko': {
                command: 'node',
                args: ['coingecko/mcp-stdio.ts'],
                env: { COINGECKO_ASK_MODE: 'heuristic' },
              },
            },
          },
          attribution: COINGECKO_ATTRIBUTION,
          disclaimer: NOT_FINANCIAL_ADVICE,
        }),
      );
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/devnet/balances') {
      const address = url.searchParams.get('address') || '';
      const { loadSolanaWeb3 } = await import('../devnet/solana-load.ts');
      const { DEFAULT_DEVNET_RPC, DEVNET_USDC_MINT } = await import('../devnet/constants.ts');
      const { assertDevnetGenesis } = await import('../devnet/guard.ts');
      const web3 = loadSolanaWeb3();
      const connection = new web3.Connection(
        (process.env.FALCON_DEVNET_RPC || DEFAULT_DEVNET_RPC).trim(),
        'confirmed',
      );
      await assertDevnetGenesis(connection);
      const pubkey = new web3.PublicKey(address);
      const lamports = await connection.getBalance(pubkey);
      let usdc: { amount: string; uiAmount: number | null } | null = null;
      try {
        const { loadSplToken } = await import('../devnet/solana-load.ts');
        const spl = loadSplToken();
        const ata = await spl.getAssociatedTokenAddress(new web3.PublicKey(DEVNET_USDC_MINT), pubkey);
        const bal = await connection.getTokenAccountBalance(ata);
        usdc = { amount: bal.value.amount, uiAmount: bal.value.uiAmount };
      } catch {
        usdc = null;
      }
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          network: 'devnet',
          address,
          solLamports: lamports,
          usdc,
          attribution: COINGECKO_ATTRIBUTION,
        }),
      );
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/devnet/prepare') {
      const body = await readBody(req);
      const fromAddress = String(body.fromAddress || '');
      // Preserve explicit 0 (do not coerce to the 0.1 default); undefined → 0.1.
      const amountUsdc = body.amountUsdc === undefined ? 0.1 : Number(body.amountUsdc);
      const offline = body.offline !== false || demoMode() === 'fixture';
      const coinId = typeof body.coinId === 'string' ? body.coinId : 'jupiter-exchange-solana';
      let risk: Record<string, unknown>;
      if (offline) {
        const ask = await runAskAgent(null, {
          question: `is ${coinId} OK to swap 500 dollars into?`,
          offline: true,
          mode: 'fixture',
        });
        const toolResults = (ask.toolResults as Array<Record<string, unknown>>) || [];
        // Fail closed: fixtures without a risk row mean INSUFFICIENT_DATA, never a fabricated pass.
        // Also require the verdict to name the requested asset (no Jupiter stand-in).
        const riskRow = toolResults.find((row) => row.kind === 'preswap_risk_check');
        const query = riskRow && typeof riskRow === 'object' ? (riskRow as { query?: { coinId?: string } }).query : undefined;
        risk =
          riskRow && (!query?.coinId || query.coinId === coinId)
            ? riskRow
            : ({ kind: 'preswap_risk_check', verdict: 'INSUFFICIENT_DATA', score: null } as Record<string, unknown>);
      } else {
        risk = await runPreswapRiskCheck(createCoinGeckoClient(), {
          coinId,
          notionalUsd: 500,
        });
      }
      const { gateDevnetTransfer } = await import('../devnet/gate.ts');
      const gate = gateDevnetTransfer({ verdict: String(risk.verdict || ''), amountUsdc });
      // bigint fields (amountBaseUnits) are not JSON-serializable; stringify them at the boundary.
      const gateJson = { ...gate, amountBaseUnits: gate.amountBaseUnits.toString() };
      if (!gate.allowed) {
        res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: { code: 'GATED', message: gate.reason }, gate: gateJson, risk }));
        return;
      }
      const { loadOrCreateRecipientKeypair } = await import('../devnet/recipient.ts');
      let toAddress =
        typeof body.toAddress === 'string' && body.toAddress.trim() ? body.toAddress.trim() : '';
      if (!toAddress) {
        const recipientPath =
          (process.env.FALCON_DEVNET_RECIPIENT_KEYPAIR || '').trim() || join(here, 'demo.recipient.json');
        toAddress = (await loadOrCreateRecipientKeypair(recipientPath)).address;
      }
      const { prepareUnsignedDevnetUsdcTransfer } = await import('../devnet/transfer.ts');
      const prepared = await prepareUnsignedDevnetUsdcTransfer({
        fromAddress,
        toAddress,
        amountUsdc,
        rpcUrl: process.env.FALCON_DEVNET_RPC,
      });
      sweepRelayBindings(Date.now());
      relayBindings.set(prepared.serializedTransactionBase64, { preparedAtMs: Date.now() });
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          network: 'devnet',
          gate: gateJson,
          risk: { verdict: risk.verdict, score: risk.score },
          prepared: prepared.prepared,
          serializedTransactionBase64: prepared.serializedTransactionBase64,
          attribution: COINGECKO_ATTRIBUTION,
          disclaimer: NOT_FINANCIAL_ADVICE,
        }),
      );
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/devnet/fixture-review') {
      const fixture = (await readJson(join(here, '../fixtures/devnet-transfer-review.json'))) as Record<
        string,
        unknown
      >;
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          ...fixture,
          attribution: FIXTURE_ATTRIBUTION,
          attributionUrl: COINGECKO_API_URL,
          disclaimer: NOT_FINANCIAL_ADVICE,
          mode: 'fixture',
          dataMode: 'fixture',
        }),
      );
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/devnet/submit') {
      const body = await readBody(req);
      const b64 = String(body.signedTransactionBase64 || '');
      const { loadSolanaWeb3 } = await import('../devnet/solana-load.ts');
      const { DEFAULT_DEVNET_RPC, explorerTxUrl } = await import('../devnet/constants.ts');
      const { assertDevnetGenesis } = await import('../devnet/guard.ts');
      const web3 = loadSolanaWeb3();
      const bytes = Buffer.from(b64, 'base64');
      // Bind the relay to a gated preparation BEFORE any network use: the
      // signed transaction's instructions must exactly match a transfer
      // prepared after the risk gate passed — otherwise the gate's
      // asset/amount limits don't bind.
      sweepRelayBindings(Date.now());
      let matchedBinding: string | null = null;
      try {
        const signedTx = web3.Transaction.from(bytes);
        for (const unsignedB64 of relayBindings.keys()) {
          try {
            const unsignedTx = web3.Transaction.from(Buffer.from(unsignedB64, 'base64'));
            if (transactionInstructionsEqual(signedTx, unsignedTx)) {
              matchedBinding = unsignedB64;
              break;
            }
          } catch {
            // unparsable stored preparation — ignore
          }
        }
      } catch {
        res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
        res.end(
          JSON.stringify({ error: { code: 'UNPARSABLE_TRANSACTION', message: 'signed bytes are not a legacy transaction' } }),
        );
        return;
      }
      if (!matchedBinding) {
        res.writeHead(403, { 'content-type': 'application/json; charset=utf-8' });
        res.end(
          JSON.stringify({
            error: {
              code: 'UNGATED_TRANSACTION',
              message: 'transaction does not match any gated preparation from this server; prepare first via /api/devnet/prepare',
            },
          }),
        );
        return;
      }
      relayBindings.delete(matchedBinding);
      const connection = new web3.Connection(
        (process.env.FALCON_DEVNET_RPC || DEFAULT_DEVNET_RPC).trim(),
        'confirmed',
      );
      await assertDevnetGenesis(connection);
      const signature = await connection.sendRawTransaction(bytes, {
        skipPreflight: false,
        preflightCommitment: 'confirmed',
      });
      await connection.confirmTransaction(signature, 'confirmed');
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          network: 'devnet',
          signature,
          explorerUrl: explorerTxUrl(signature, 'devnet'),
          attribution: COINGECKO_ATTRIBUTION,
        }),
      );
      return;
    }
    const api = /^\/api\/(research|watch|risk)$/.exec(url.pathname);
    if (req.method === 'POST' && api) {
      const body = await readBody(req);
      const result = await handleFlow(api[1]!, body, false);
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(result));
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found', attribution: COINGECKO_ATTRIBUTION }));
  } catch (error) {
    res.writeHead(500, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        error: {
          code: 'DEMO_ERROR',
          message: redactSecrets(error instanceof Error ? error.message : String(error)),
        },
        attribution: COINGECKO_ATTRIBUTION,
        disclaimer: NOT_FINANCIAL_ADVICE,
      }),
    );
  }
});

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  server.listen(port, '127.0.0.1', () => {
    process.stdout.write(
      `CoinGecko demo on http://127.0.0.1:${port}/ (mode=${demoMode()})\n${COINGECKO_ATTRIBUTION} — ${COINGECKO_API_URL}\n${NOT_FINANCIAL_ADVICE}\n`,
    );
  });
}

export { server, demoMode, handleAsk, handleFlow };
