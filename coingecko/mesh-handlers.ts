/**
 * Mesh-facing CoinGecko handlers. Mesh imports this TypeScript module for
 * /v1/public/coingecko routes so hackathon logic stays in coingecko/.
 */
import { createCoinGeckoClient } from './client.ts';
import { CoinGeckoError } from './errors.ts';
import { COINGECKO_TOOL_DEFS, dispatchCoinGeckoTool, toolErrorPayload, type McpToolDef } from './tools.ts';
import type { ToolSchemaMap } from './schemas.ts';

const TOOL_NAMES = new Set(COINGECKO_TOOL_DEFS.map((tool) => tool.name));

export function listCoinGeckoTools(): McpToolDef[] {
  return COINGECKO_TOOL_DEFS;
}

export async function handleCoinGeckoTool(
  name: string,
  args: unknown,
): Promise<{ ok: true; result: Record<string, unknown> } | { ok: false; status: number; result: Record<string, unknown> }> {
  if (!TOOL_NAMES.has(name as keyof ToolSchemaMap)) {
    return {
      ok: false,
      status: 404,
      result: toolErrorPayload(new CoinGeckoError('NOT_FOUND', `Unknown CoinGecko tool: ${name}`)),
    };
  }
  try {
    const client = createCoinGeckoClient();
    const result = await dispatchCoinGeckoTool(name as keyof ToolSchemaMap, args, client);
    return { ok: true, result };
  } catch (error) {
    const status =
      error instanceof CoinGeckoError
        ? error.code === 'CONFIG_ERROR'
          ? 400
          : error.code === 'NOT_FOUND'
            ? 404
            : error.code === 'RATE_LIMITED'
              ? 429
              : 502
        : 500;
    return { ok: false, status, result: toolErrorPayload(error) };
  }
}
