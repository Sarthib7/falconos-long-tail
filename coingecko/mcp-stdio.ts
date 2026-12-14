#!/usr/bin/env node
/**
 * Standalone Falcon Coingecko MCP server (product surface for falcon_cg_* + falcon_cg_ask).
 *
 * One command from the repo root:
 *   npm run coingecko:mcp
 *
 * Default: MCP JSON-RPC over stdio (Claude Desktop / Cursor stdio).
 * Optional HTTP (Streamable-friendly JSON-RPC POST /mcp):
 *   npm run coingecko:mcp -- --http 8793
 *
 * No secrets logged. Observation only. Not financial advice.
 */
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import { createCoinGeckoClient } from './client.ts';
import { COINGECKO_ATTRIBUTION, COINGECKO_API_URL, NOT_FINANCIAL_ADVICE } from './attribution.ts';
import { redactSecrets } from './errors.ts';
import { COINGECKO_TOOL_DEFS, dispatchCoinGeckoTool, toolErrorPayload } from './tools.ts';
import type { ToolSchemaMap } from './schemas.ts';

const SERVER_INFO = {
  name: 'falcon-coingecko',
  version: '0.1.0',
  instructions: [
    'Public CoinGecko long-tail tools (falcon_cg_*). Observation only.',
    COINGECKO_ATTRIBUTION,
    NOT_FINANCIAL_ADVICE,
    'Never recommend trades. Falcon never holds keys or signs transactions from these tools.',
  ].join(' '),
};

type JsonRpc = {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
};

function toolList() {
  return COINGECKO_TOOL_DEFS.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
  }));
}

async function callTool(name: string, args: unknown): Promise<Record<string, unknown>> {
  try {
    const client = createCoinGeckoClient();
    return await dispatchCoinGeckoTool(name as keyof ToolSchemaMap, args ?? {}, client);
  } catch (error) {
    return toolErrorPayload(error);
  }
}

const MCP_PROTOCOL_VERSIONS = ['2025-03-26', '2024-11-05'] as const;
const DEFAULT_MCP_PROTOCOL_VERSION = '2025-03-26';

export async function handleMcpMessage(message: JsonRpc): Promise<Record<string, unknown> | null> {
  const id = message.id ?? null;
  const method = String(message.method || '');
  if (method === 'notifications/initialized' || method === 'initialized' || method === 'notifications/cancelled') {
    return null;
  }
  try {
    if (method === 'initialize') {
      const params = (message.params || {}) as { protocolVersion?: string };
      const requested = String(params.protocolVersion || '').trim();
      const protocolVersion = (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
        ? requested
        : DEFAULT_MCP_PROTOCOL_VERSION;
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        },
      };
    }
    if (method === 'tools/list') {
      return { jsonrpc: '2.0', id, result: { tools: toolList() } };
    }
    if (method === 'tools/call') {
      const params = (message.params || {}) as { name?: string; arguments?: unknown };
      const name = String(params.name || '');
      const result = await callTool(name, params.arguments ?? {});
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          structuredContent: result,
          isError: result.kind === 'error',
        },
      };
    }
    if (method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} };
    }
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    };
  } catch (error) {
    return {
      jsonrpc: '2.0',
      id,
      error: {
        code: -32000,
        message: redactSecrets(error instanceof Error ? error.message : String(error)),
      },
    };
  }
}

function parseArgs(argv: string[]): { httpPort: number | null } {
  const httpIdx = argv.indexOf('--http');
  if (httpIdx >= 0) {
    const raw = argv[httpIdx + 1];
    const port = raw && !raw.startsWith('-') ? Number(raw) : 8793;
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error('--http requires a valid port');
    }
    return { httpPort: port };
  }
  return { httpPort: null };
}

async function runStdio(): Promise<void> {
  process.stderr.write(
    `falcon-coingecko MCP (stdio) · ${COINGECKO_ATTRIBUTION} · ${COINGECKO_API_URL}\n${NOT_FINANCIAL_ADVICE}\n`,
  );
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let message: JsonRpc;
    try {
      message = JSON.parse(trimmed) as JsonRpc;
    } catch {
      continue;
    }
    const response = await handleMcpMessage(message);
    if (response) process.stdout.write(`${JSON.stringify(response)}\n`);
  }
}

async function runHttp(port: number): Promise<void> {
  const { rejectHostHeader } = await import('./loopback-guard.ts');
  const configuredHost = (process.env.COINGECKO_MCP_HOST || '').trim() || null;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://127.0.0.1:${port}`);
    const hostReject = rejectHostHeader(req.headers.host, port, configuredHost);
    if (hostReject) {
      res.writeHead(403, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: hostReject }));
      return;
    }
    // Loopback-only listener: refuse browser cross-origin calls (DNS rebinding).
    const origin = req.headers.origin;
    if (origin && !/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(String(origin))) {
      res.writeHead(403, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'loopback listener refuses cross-origin browser calls' }));
      return;
    }
    if (req.method === 'GET' && (url.pathname === '/healthz' || url.pathname === '/readyz')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: url.pathname === '/readyz' ? 'ready' : 'alive', server: SERVER_INFO.name }));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          ...SERVER_INFO,
          mcpPath: '/mcp',
          attribution: COINGECKO_ATTRIBUTION,
          disclaimer: NOT_FINANCIAL_ADVICE,
        }),
      );
      return;
    }
    if (req.method === 'POST' && url.pathname === '/mcp') {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      let message: JsonRpc;
      try {
        message = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as JsonRpc;
      } catch {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'invalid JSON' }));
        return;
      }
      const response = await handleMcpMessage(message);
      // Notifications (no JSON-RPC id / handler returned null) → HTTP 202, empty body.
      if (response === null) {
        res.writeHead(202);
        res.end();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(response));
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  });
  server.listen(port, '127.0.0.1', () => {
    process.stderr.write(
      `falcon-coingecko MCP HTTP on http://127.0.0.1:${port}/mcp · ${COINGECKO_ATTRIBUTION}\n${NOT_FINANCIAL_ADVICE}\n`,
    );
  });
}

const isDirect =
  process.argv[1] &&
  (process.argv[1].endsWith('coingecko/mcp-stdio.ts') || process.argv[1].endsWith('coingecko/mcp-stdio.js'));

if (isDirect) {
  const { httpPort } = parseArgs(process.argv.slice(2));
  if (httpPort) await runHttp(httpPort);
  else await runStdio();
}

export { SERVER_INFO, toolList, callTool };
