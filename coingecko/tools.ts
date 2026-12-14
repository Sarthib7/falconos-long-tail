import type { z } from 'zod';
import { withDisclosure } from './attribution.ts';
import { CoinGeckoClient } from './client.ts';
import { CoinGeckoError } from './errors.ts';
import { runPreswapRiskCheck } from './flows/risk.ts';
import { runTokenResearch } from './flows/research.ts';
import { runWatchlistMonitor } from './flows/watchlist.ts';
import { toolInputSchemas, toolJsonSchemas, type ToolSchemaMap } from './schemas.ts';

export interface McpToolDef {
  name: keyof ToolSchemaMap;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: { readOnlyHint: boolean; openWorldHint: boolean; destructiveHint?: boolean };
}

export const COINGECKO_TOOL_DEFS: McpToolDef[] = [
  {
    name: 'falcon_cg_simple_price',
    title: 'CoinGecko simple price',
    description:
      'Read CoinGecko simple price for one or more coin ids. Public market observation only. Data by Coingecko API. Not financial advice.',
    inputSchema: toolJsonSchemas.falcon_cg_simple_price,
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'falcon_cg_coin_markets',
    title: 'CoinGecko coin markets',
    description:
      'Read CoinGecko coins/markets rows (price, market cap, volume). Observation only. Data by Coingecko API. Not financial advice.',
    inputSchema: toolJsonSchemas.falcon_cg_coin_markets,
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'falcon_cg_coin_by_contract',
    title: 'CoinGecko coin by Solana contract',
    description:
      'Read CoinGecko coin detail by Solana contract address. Observation only. Data by Coingecko API. Not financial advice.',
    inputSchema: toolJsonSchemas.falcon_cg_coin_by_contract,
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'falcon_cg_onchain_token',
    title: 'CoinGecko onchain Solana token',
    description:
      'Read GeckoTerminal-style onchain Solana token and top pool data from CoinGecko. Observation only. Data by Coingecko API. Not financial advice.',
    inputSchema: toolJsonSchemas.falcon_cg_onchain_token,
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'falcon_cg_trending',
    title: 'CoinGecko trending',
    description:
      'Read CoinGecko search/trending coins. Observation only. Data by Coingecko API. Not financial advice.',
    inputSchema: toolJsonSchemas.falcon_cg_trending,
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'falcon_cg_tokenized_stocks',
    title: 'CoinGecko tokenized stocks',
    description:
      'Read CoinGecko RWA/tokenized stock list and markets when the API exposes them. Observation only. Data by Coingecko API. Not financial advice.',
    inputSchema: toolJsonSchemas.falcon_cg_tokenized_stocks,
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'falcon_cg_token_research',
    title: 'Solana token research report',
    description:
      'Build a Solana token research report from CoinGecko price, market, volume, and pool/liquidity data. Observation only; not a recommendation. Data by Coingecko API. Not financial advice.',
    inputSchema: toolJsonSchemas.falcon_cg_token_research,
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'falcon_cg_watchlist_monitor',
    title: 'Watchlist threshold monitor',
    description:
      'Monitor a Solana/CoinGecko watchlist for price-move and liquidity-drop threshold alerts. Alerts are observations, not trade signals. Data by Coingecko API. Not financial advice.',
    inputSchema: toolJsonSchemas.falcon_cg_watchlist_monitor,
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'falcon_cg_preswap_risk',
    title: 'Pre-swap risk check',
    description:
      'Run a pre-swap observational risk check (liquidity depth, volatility, pool age, concentration). Returns a structured verdict with reasons. Does not clear or approve any trade. Data by Coingecko API. Not financial advice.',
    inputSchema: toolJsonSchemas.falcon_cg_preswap_risk,
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'falcon_cg_ask',
    title: 'Ask Coingecko research agent',
    description:
      'Natural-language ask agent: plans falcon_cg_* calls (and suggests related Solana MCP tools), executes Coingecko observations, returns a cited answer. Observation only. Data by Coingecko API. Not financial advice.',
    inputSchema: toolJsonSchemas.falcon_cg_ask,
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
];

export function parseToolInput<K extends keyof ToolSchemaMap>(
  name: K,
  args: unknown,
): z.infer<ToolSchemaMap[K]> {
  const schema = toolInputSchemas[name];
  const parsed = schema.safeParse(args ?? {});
  if (!parsed.success) {
    throw new CoinGeckoError('CONFIG_ERROR', parsed.error.issues.map((issue) => issue.message).join('; '));
  }
  return parsed.data as z.infer<ToolSchemaMap[K]>;
}

export async function dispatchCoinGeckoTool(
  name: keyof ToolSchemaMap,
  args: unknown,
  client: CoinGeckoClient,
): Promise<Record<string, unknown>> {
  switch (name) {
    case 'falcon_cg_simple_price': {
      const input = parseToolInput(name, args);
      const prices = await client.simplePrice({
        ids: input.ids.split(',').map((id) => id.trim()).filter(Boolean),
        vsCurrencies: input.vsCurrencies?.split(',').map((v) => v.trim()).filter(Boolean),
      });
      return withDisclosure({ kind: 'simple_price', prices });
    }
    case 'falcon_cg_coin_markets': {
      const input = parseToolInput(name, args);
      const markets = await client.coinMarkets({
        vsCurrency: input.vsCurrency,
        ids: input.ids?.split(',').map((id) => id.trim()).filter(Boolean),
        category: input.category,
        perPage: input.perPage,
        page: input.page,
      });
      return withDisclosure({ kind: 'coin_markets', markets });
    }
    case 'falcon_cg_coin_by_contract': {
      const input = parseToolInput(name, args);
      const coin = await client.coinByContract(input.platform || 'solana', input.contractAddress);
      return withDisclosure({ kind: 'coin_by_contract', coin });
    }
    case 'falcon_cg_onchain_token': {
      const input = parseToolInput(name, args);
      const token = await client.onchainToken(input.network || 'solana', input.contractAddress, true);
      return withDisclosure({ kind: 'onchain_token', token });
    }
    case 'falcon_cg_trending': {
      parseToolInput(name, args);
      const trending = await client.trending();
      return withDisclosure({ kind: 'trending', trending });
    }
    case 'falcon_cg_tokenized_stocks': {
      const input = parseToolInput(name, args);
      let list: unknown = null;
      let markets: unknown = null;
      const gaps: string[] = [];
      try {
        list = await client.tokenizedStocksList();
      } catch (error) {
        gaps.push(error instanceof CoinGeckoError ? error.code : 'LIST_UNAVAILABLE');
      }
      try {
        markets = await client.tokenizedStocksMarkets(input.perPage ?? 25, input.page ?? 1);
      } catch (error) {
        gaps.push(error instanceof CoinGeckoError ? `markets:${error.code}` : 'MARKETS_UNAVAILABLE');
      }
      return withDisclosure({ kind: 'tokenized_stocks', list, markets, gaps });
    }
    case 'falcon_cg_token_research': {
      const input = parseToolInput(name, args);
      return runTokenResearch(client, input);
    }
    case 'falcon_cg_watchlist_monitor': {
      const input = parseToolInput(name, args);
      return runWatchlistMonitor(client, input);
    }
    case 'falcon_cg_preswap_risk': {
      const input = parseToolInput(name, args);
      return runPreswapRiskCheck(client, input);
    }
    case 'falcon_cg_ask': {
      const input = parseToolInput(name, args);
      const { runAskAgent } = await import('./flows/ask.ts');
      return runAskAgent(client, input);
    }
    default: {
      const _exhaustive: never = name;
      throw new CoinGeckoError('CONFIG_ERROR', `Unknown CoinGecko tool: ${String(_exhaustive)}`);
    }
  }
}

export function toolErrorPayload(error: unknown): Record<string, unknown> {
  if (error instanceof CoinGeckoError) {
    return withDisclosure({
      kind: 'error',
      error: error.toJSON(),
    });
  }
  return withDisclosure({
    kind: 'error',
    error: { code: 'INTERNAL_ERROR', message: 'Unexpected CoinGecko tool failure' },
  });
}
