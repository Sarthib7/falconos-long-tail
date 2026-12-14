import { z } from 'zod';

const solanaAddress = z
  .string()
  .min(32)
  .max(44)
  .regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/, 'expected base58 Solana address');

export const simplePriceInputSchema = z
  .object({
    ids: z.string().min(1).max(500).describe('Comma-separated CoinGecko coin ids'),
    vsCurrencies: z.string().min(1).max(64).optional().describe('Comma-separated vs currencies (default usd)'),
  })
  .strict();

export const coinMarketsInputSchema = z
  .object({
    vsCurrency: z.string().min(1).max(16).optional(),
    ids: z.string().min(1).max(500).optional(),
    category: z.string().min(1).max(128).optional(),
    perPage: z.number().int().min(1).max(250).optional(),
    page: z.number().int().min(1).max(100).optional(),
  })
  .strict();

export const coinByContractInputSchema = z
  .object({
    contractAddress: solanaAddress,
    platform: z.string().min(1).max(32).optional().describe('Asset platform id (default solana)'),
  })
  .strict();

export const onchainTokenInputSchema = z
  .object({
    contractAddress: solanaAddress,
    network: z.string().min(1).max(32).optional().describe('Onchain network id (default solana)'),
  })
  .strict();

export const trendingInputSchema = z.object({}).strict();

export const tokenizedStocksInputSchema = z
  .object({
    perPage: z.number().int().min(1).max(250).optional(),
    page: z.number().int().min(1).max(100).optional(),
  })
  .strict();

export const tokenResearchInputSchema = z
  .object({
    coinId: z.string().min(1).max(128).optional(),
    contractAddress: solanaAddress.optional(),
    network: z.string().min(1).max(32).optional(),
  })
  .strict()
  .refine((value) => Boolean(value.coinId || value.contractAddress), {
    message: 'coinId or contractAddress is required',
  });

export const watchlistMonitorInputSchema = z
  .object({
    items: z
      .array(
        z
          .object({
            coinId: z.string().min(1).max(128).optional(),
            contractAddress: solanaAddress.optional(),
            baselinePriceUsd: z.number().positive().optional(),
            baselineLiquidityUsd: z.number().nonnegative().optional(),
          })
          .strict()
          .refine((item) => Boolean(item.coinId || item.contractAddress), {
            message: 'each item needs coinId or contractAddress',
          }),
      )
      .min(1)
      .max(25),
    priceMovePctThreshold: z.number().positive().max(1000).optional(),
    liquidityDropPctThreshold: z.number().positive().max(100).optional(),
    network: z.string().min(1).max(32).optional(),
  })
  .strict();

export const preswapRiskInputSchema = z
  .object({
    contractAddress: solanaAddress.optional(),
    network: z.string().min(1).max(32).optional(),
    coinId: z.string().min(1).max(128).optional(),
    notionalUsd: z.number().positive().max(1_000_000_000).optional(),
  })
  .strict()
  .refine((value) => Boolean(value.contractAddress || value.coinId), {
    message: 'contractAddress or coinId is required',
  });

export const askInputSchema = z
  .object({
    question: z.string().min(1).max(2000),
    // Public/remote ask never accepts `codex` (local coding agent). CLI may still
    // request codex via allowCodex on runAskAgent outside this schema.
    mode: z.enum(['fixture', 'heuristic', 'llm']).optional(),
    offline: z.boolean().optional(),
  })
  .strict();

export type ToolSchemaMap = {
  falcon_cg_simple_price: typeof simplePriceInputSchema;
  falcon_cg_coin_markets: typeof coinMarketsInputSchema;
  falcon_cg_coin_by_contract: typeof coinByContractInputSchema;
  falcon_cg_onchain_token: typeof onchainTokenInputSchema;
  falcon_cg_trending: typeof trendingInputSchema;
  falcon_cg_tokenized_stocks: typeof tokenizedStocksInputSchema;
  falcon_cg_token_research: typeof tokenResearchInputSchema;
  falcon_cg_watchlist_monitor: typeof watchlistMonitorInputSchema;
  falcon_cg_preswap_risk: typeof preswapRiskInputSchema;
  falcon_cg_ask: typeof askInputSchema;
};

export const toolInputSchemas: ToolSchemaMap = {
  falcon_cg_simple_price: simplePriceInputSchema,
  falcon_cg_coin_markets: coinMarketsInputSchema,
  falcon_cg_coin_by_contract: coinByContractInputSchema,
  falcon_cg_onchain_token: onchainTokenInputSchema,
  falcon_cg_trending: trendingInputSchema,
  falcon_cg_tokenized_stocks: tokenizedStocksInputSchema,
  falcon_cg_token_research: tokenResearchInputSchema,
  falcon_cg_watchlist_monitor: watchlistMonitorInputSchema,
  falcon_cg_preswap_risk: preswapRiskInputSchema,
  falcon_cg_ask: askInputSchema,
};

/** Draft-07-ish JSON Schema objects for MCP fixtures (additionalProperties: false). */
export const toolJsonSchemas: Record<keyof ToolSchemaMap, Record<string, unknown>> = {
  falcon_cg_simple_price: {
    type: 'object',
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    properties: {
      ids: { type: 'string', minLength: 1, maxLength: 500, description: 'Comma-separated CoinGecko coin ids' },
      vsCurrencies: {
        type: 'string',
        minLength: 1,
        maxLength: 64,
        description: 'Comma-separated vs currencies (default usd)',
      },
    },
    required: ['ids'],
    additionalProperties: false,
  },
  falcon_cg_coin_markets: {
    type: 'object',
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    properties: {
      vsCurrency: { type: 'string', minLength: 1, maxLength: 16 },
      ids: { type: 'string', minLength: 1, maxLength: 500 },
      category: { type: 'string', minLength: 1, maxLength: 128 },
      perPage: { type: 'integer', minimum: 1, maximum: 250 },
      page: { type: 'integer', minimum: 1, maximum: 100 },
    },
    additionalProperties: false,
  },
  falcon_cg_coin_by_contract: {
    type: 'object',
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    properties: {
      contractAddress: {
        type: 'string',
        minLength: 32,
        maxLength: 44,
        pattern: '^[1-9A-HJ-NP-Za-km-z]{32,44}$',
        description: 'Solana mint / contract address',
      },
      platform: { type: 'string', minLength: 1, maxLength: 32, description: 'Asset platform id (default solana)' },
    },
    required: ['contractAddress'],
    additionalProperties: false,
  },
  falcon_cg_onchain_token: {
    type: 'object',
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    properties: {
      contractAddress: {
        type: 'string',
        minLength: 32,
        maxLength: 44,
        pattern: '^[1-9A-HJ-NP-Za-km-z]{32,44}$',
      },
      network: { type: 'string', minLength: 1, maxLength: 32, description: 'Onchain network id (default solana)' },
    },
    required: ['contractAddress'],
    additionalProperties: false,
  },
  falcon_cg_trending: {
    type: 'object',
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    properties: {},
    additionalProperties: false,
  },
  falcon_cg_tokenized_stocks: {
    type: 'object',
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    properties: {
      perPage: { type: 'integer', minimum: 1, maximum: 250 },
      page: { type: 'integer', minimum: 1, maximum: 100 },
    },
    additionalProperties: false,
  },
  falcon_cg_token_research: {
    type: 'object',
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    properties: {
      coinId: { type: 'string', minLength: 1, maxLength: 128 },
      contractAddress: {
        type: 'string',
        minLength: 32,
        maxLength: 44,
        pattern: '^[1-9A-HJ-NP-Za-km-z]{32,44}$',
      },
      network: { type: 'string', minLength: 1, maxLength: 32 },
    },
    additionalProperties: false,
  },
  falcon_cg_watchlist_monitor: {
    type: 'object',
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    properties: {
      items: {
        type: 'array',
        minItems: 1,
        maxItems: 25,
        items: {
          type: 'object',
          properties: {
            coinId: { type: 'string', minLength: 1, maxLength: 128 },
            contractAddress: {
              type: 'string',
              minLength: 32,
              maxLength: 44,
              pattern: '^[1-9A-HJ-NP-Za-km-z]{32,44}$',
            },
            baselinePriceUsd: { type: 'number', exclusiveMinimum: 0 },
            baselineLiquidityUsd: { type: 'number', minimum: 0 },
          },
          additionalProperties: false,
        },
      },
      priceMovePctThreshold: { type: 'number', exclusiveMinimum: 0, maximum: 1000 },
      liquidityDropPctThreshold: { type: 'number', exclusiveMinimum: 0, maximum: 100 },
      network: { type: 'string', minLength: 1, maxLength: 32 },
    },
    required: ['items'],
    additionalProperties: false,
  },
  falcon_cg_preswap_risk: {
    type: 'object',
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    properties: {
      contractAddress: {
        type: 'string',
        minLength: 32,
        maxLength: 44,
        pattern: '^[1-9A-HJ-NP-Za-km-z]{32,44}$',
      },
      network: { type: 'string', minLength: 1, maxLength: 32 },
      coinId: { type: 'string', minLength: 1, maxLength: 128 },
      notionalUsd: { type: 'number', exclusiveMinimum: 0, maximum: 1000000000 },
    },
    additionalProperties: false,
  },
  falcon_cg_ask: {
    type: 'object',
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    properties: {
      question: { type: 'string', minLength: 1, maxLength: 2000 },
      mode: { type: 'string', enum: ['fixture', 'heuristic', 'llm'] },
      offline: { type: 'boolean' },
    },
    required: ['question'],
    additionalProperties: false,
  },
};
