#!/usr/bin/env node
/**
 * Minimal CoinGecko demo CLI for the three agent flows.
 * Usage:
 *   node coingecko/cli.ts research --coin-id solana
 *   node coingecko/cli.ts research --contract <mint>
 *   node coingecko/cli.ts watch --coin-id solana --price-move 5
 *   node coingecko/cli.ts risk --contract <mint> --notional 100
 *   node coingecko/cli.ts ask --question "watch BONK and WIF for 10% moves"
 *   node coingecko/cli.ts ask "research WIF"
 *   node coingecko/cli.ts demo
 */
import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCoinGeckoClient } from './client.ts';
import { configSummary, loadCoinGeckoConfig } from './config.ts';
import { CoinGeckoError, redactSecrets } from './errors.ts';
import { runAskAgent, type AskInput } from './flows/ask.ts';
import { runPreswapRiskCheck } from './flows/risk.ts';
import { runTokenResearch } from './flows/research.ts';
import { runWatchlistMonitor } from './flows/watchlist.ts';
import {
  COINGECKO_ATTRIBUTION,
  COINGECKO_API_URL,
  FIXTURE_ATTRIBUTION,
  FIXTURE_DATA_BANNER,
  NOT_FINANCIAL_ADVICE,
} from './attribution.ts';
import type { PlannerMode } from './planner.ts';

/** Local CLI ask options — Codex is allowed here only (never on demo/MCP/remote). */
export function buildCliAskInput(options: {
  question: string;
  offline?: boolean;
  mode?: PlannerMode;
}): AskInput {
  return {
    question: options.question,
    offline: options.offline,
    mode: options.mode,
    allowCodex: true,
  };
}

const HELP = `FalconOS CoinGecko research demo (Long Tail hackathon)

${COINGECKO_ATTRIBUTION} — ${COINGECKO_API_URL}
${NOT_FINANCIAL_ADVICE}

Commands:
  ask [--question <text> | <positional question...>] [--offline]
  research --coin-id <id> [--contract <mint>] [--offline]
  watch --coin-id <id> [--price-move <pct>] [--liquidity-drop <pct>] [--baseline-liquidity <usd>] [--offline]
  risk --contract <mint> [--notional <usd>] [--coin-id <id>] [--offline]
  demo                         Fixture-backed offline demo of all three flows
  tools                        List MCP tool names

Env:
  COINGECKO_API_KEY            optional
  COINGECKO_API_TIER           demo|pro (default pro when key set)
  COINGECKO_ASK_MODE           fixture|heuristic|llm|codex (default: llm when FALCON_LLM_* set)
  FALCON_LLM_*                 OpenAI-compatible planner/writer
  FALCON_MESH_API_URL          optional Mesh for Solana read-only tools
  COINGECKO_DEMO_MODE          live when COINGECKO_API_KEY is set; fixture otherwise
`;

const DEMO_MINT = 'So11111111111111111111111111111111111111112';

function printJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

async function offlineDemo(): Promise<Record<string, unknown>> {
  const fixtures = await import('./fixtures/demo-bundle.json', { with: { type: 'json' } });
  const bundle = fixtures.default as {
    research: Record<string, unknown>;
    watchlist: Record<string, unknown>;
    risk: Record<string, unknown>;
  };
  const flows = Object.fromEntries(
    Object.entries(bundle).map(([key, value]) => [
      key,
      value && typeof value === 'object'
        ? { ...value, attribution: FIXTURE_ATTRIBUTION, dataMode: 'fixture' }
        : value,
    ]),
  );
  return {
    mode: 'offline-demo',
    dataMode: 'fixture',
    banner: FIXTURE_DATA_BANNER,
    attribution: FIXTURE_ATTRIBUTION,
    attributionUrl: COINGECKO_API_URL,
    disclaimer: NOT_FINANCIAL_ADVICE,
    flows,
  };
}

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    strict: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      'coin-id': { type: 'string' },
      contract: { type: 'string' },
      notional: { type: 'string' },
      'price-move': { type: 'string' },
      'liquidity-drop': { type: 'string' },
      'baseline-liquidity': { type: 'string' },
      network: { type: 'string' },
      question: { type: 'string' },
      offline: { type: 'boolean' },
    },
  });

  if (values.help || positionals.length === 0) {
    process.stdout.write(HELP);
    return values.help ? 0 : 2;
  }

  const command = positionals[0];
  if (command === 'tools') {
    const { COINGECKO_TOOL_DEFS } = await import('./tools.ts');
    printJson({
      attribution: COINGECKO_ATTRIBUTION,
      attributionUrl: COINGECKO_API_URL,
      disclaimer: NOT_FINANCIAL_ADVICE,
      tools: COINGECKO_TOOL_DEFS.map((tool) => ({ name: tool.name, title: tool.title })),
    });
    return 0;
  }

  if (command === 'demo') {
    process.stderr.write(`${FIXTURE_DATA_BANNER}\n${FIXTURE_ATTRIBUTION}\n`);
    printJson(await offlineDemo());
    return 0;
  }

  const config = loadCoinGeckoConfig();
  const client = createCoinGeckoClient({ config });

  try {
    if (command === 'ask') {
      const positionalQuestion = positionals.slice(1).join(' ').trim();
      const question = (values.question || positionalQuestion).trim();
      if (!question) {
        throw new CoinGeckoError('CONFIG_ERROR', 'ask needs --question <text> or a positional question');
      }
      const offline = Boolean(values.offline) || !config.apiKey;
      if (offline) {
        process.stderr.write(
          `Using illustrative fixture data (${FIXTURE_ATTRIBUTION})\n`,
        );
      }
      const report = await runAskAgent(
        offline ? null : client,
        buildCliAskInput({
          question,
          offline,
          mode: offline ? 'fixture' : undefined,
        }),
      );
      printJson({ config: configSummary(config), report });
      return 0;
    }
    if (command === 'research' || command === 'watch' || command === 'risk') {
      if (values.offline) {
        process.stderr.write(`${FIXTURE_DATA_BANNER}\n${FIXTURE_ATTRIBUTION}\n`);
        const fixtures = await import('./fixtures/demo-bundle.json', { with: { type: 'json' } });
        const bundle = fixtures.default as Record<string, Record<string, unknown>>;
        const key = command === 'watch' ? 'watchlist' : command === 'risk' ? 'risk' : 'research';
        const report = {
          ...bundle[key],
          attribution: FIXTURE_ATTRIBUTION,
          dataMode: 'fixture' as const,
          mode: 'fixture' as const,
        };
        printJson({
          config: configSummary(config),
          dataMode: 'fixture',
          banner: FIXTURE_DATA_BANNER,
          attribution: FIXTURE_ATTRIBUTION,
          report,
        });
        return 0;
      }
    }
    if (command === 'research') {
      const report = await runTokenResearch(client, {
        coinId: values['coin-id'],
        contractAddress: values.contract,
        network: values.network,
      });
      printJson({ config: configSummary(config), report });
      return 0;
    }
    if (command === 'watch') {
      const coinId = values['coin-id'];
      if (!coinId && !values.contract) throw new CoinGeckoError('CONFIG_ERROR', 'watch needs --coin-id or --contract');
      const report = await runWatchlistMonitor(client, {
        items: [
          {
            coinId,
            contractAddress: values.contract,
            baselineLiquidityUsd: values['baseline-liquidity']
              ? Number(values['baseline-liquidity'])
              : undefined,
          },
        ],
        priceMovePctThreshold: values['price-move'] ? Number(values['price-move']) : undefined,
        liquidityDropPctThreshold: values['liquidity-drop'] ? Number(values['liquidity-drop']) : undefined,
        network: values.network,
      });
      printJson({ config: configSummary(config), report });
      return 0;
    }
    if (command === 'risk') {
      const contract = values.contract || DEMO_MINT;
      const report = await runPreswapRiskCheck(client, {
        contractAddress: contract,
        coinId: values['coin-id'],
        network: values.network,
        notionalUsd: values.notional ? Number(values.notional) : undefined,
      });
      printJson({ config: configSummary(config), report });
      return 0;
    }
    process.stderr.write(`Unknown command: ${command}\n${HELP}`);
    return 2;
  } catch (error) {
    const message =
      error instanceof CoinGeckoError
        ? JSON.stringify(error.toJSON())
        : redactSecrets(error instanceof Error ? error.message : String(error));
    process.stderr.write(`${message}\n`);
    return 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  }).catch((error) => {
    console.error(redactSecrets(error instanceof Error ? error.message : String(error)));
    process.exitCode = 1;
  });
}

export { main };
