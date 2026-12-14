/**
 * Ask agent: plan → resolve mints → execute falcon_cg_* + allowlisted Solana reads → cited answer.
 * Never recommends a trade. Always attaches attribution + NFA. Bans "safe"/"buy"/"sell" advice.
 */
import {
  COINGECKO_ATTRIBUTION,
  COINGECKO_API_URL,
  FIXTURE_ATTRIBUTION,
  FIXTURE_DATA_BANNER,
  NOT_FINANCIAL_ADVICE,
  withDisclosure,
} from '../attribution.ts';
import type { CoinGeckoClient } from '../client.ts';
import { CoinGeckoError, sanitizeFallbackReason } from '../errors.ts';
import { chatText, loadLlmConfig } from '../llm.ts';
import {
  planQuestion,
  resolvePlannerMode,
  type AskPlan,
  type PlannerMode,
  type PlannedToolCall,
} from '../planner.ts';
import { resolveSolanaMint } from '../resolve.ts';
import { callSolanaReadonlyTool } from '../solana-readonly.ts';
import { dispatchCoinGeckoTool } from '../tools.ts';
import type { ToolSchemaMap } from '../schemas.ts';
import {
  answerGroundedInCitedFacts,
  buildCitedFacts,
  buildCitedFactsBundle,
  collectCitedDisplayValues,
  factsBlockFingerprint,
  describeUsedSources,
  formatCitedFactsForPrompt,
  formatCitedFactsTable,
  formatPct,
  formatUsd,
  materializeSlotAnswer,
  num,
  orderAssetsByQuestion,
  renderFactsBlock,
  renderPlaceholders,
  tokenizedStockPrice,
  trendingItemMetrics,
  usedSourceFamilies,
  validateContextParagraph,
  validatePlaceholderAnswer,
  type CitedFact,
} from './cited-facts.ts';

export {
  answerGroundedInCitedFacts,
  buildCitedFacts,
  buildCitedFactsBundle,
  collectCitedDisplayValues,
  describeUsedSources,
  factsBlockFingerprint,
  formatCitedFactsForPrompt,
  formatCitedFactsTable,
  formatPct,
  formatUsd,
  materializeSlotAnswer,
  num,
  orderAssetsByQuestion,
  renderFactsBlock,
  renderPlaceholders,
  tokenizedStockPrice,
  trendingItemMetrics,
  usedSourceFamilies,
  validateContextParagraph,
  validatePlaceholderAnswer,
  type CitedFact,
};

export interface AskInput {
  question: string;
  mode?: PlannerMode;
  offline?: boolean;
  /** Local CLI only — never set on public Mesh / MCP / demo HTTP routes. */
  allowCodex?: boolean;
  /** Override Mesh base URL (tests). Empty/null skips Solana read-only suggestions. */
  meshApiUrl?: string | null;
}

export interface ApiCallCitation {
  tool: string;
  endpoint: string;
  feeds: string[];
  reason: string;
  args: Record<string, unknown>;
}

export type WriterMode = 'deterministic' | 'llm' | 'facts-only' | 'deterministic-fallback';

const TOOL_ENDPOINT: Record<Exclude<keyof ToolSchemaMap, 'falcon_cg_ask'>, { endpoint: string; feeds: string[] }> = {
  falcon_cg_simple_price: { endpoint: 'GET /simple/price', feeds: ['priceUsd'] },
  falcon_cg_coin_markets: {
    endpoint: 'GET /coins/markets',
    feeds: ['priceUsd', 'marketCapUsd', 'volumeH24Usd', 'changeH24Pct'],
  },
  falcon_cg_coin_by_contract: {
    endpoint: 'GET /coins/{platform}/contract/{address}',
    feeds: ['identity', 'market'],
  },
  falcon_cg_onchain_token: {
    endpoint: 'GET /onchain/networks/{network}/tokens/{address} (+ pools)',
    feeds: ['liquidity', 'pools', 'priceUsd', 'changeH24Pct'],
  },
  falcon_cg_trending: { endpoint: 'GET /search/trending', feeds: ['trending'] },
  falcon_cg_tokenized_stocks: {
    endpoint: 'GET /rwas/list + /rwas/markets',
    feeds: ['tokenizedStocks'],
  },
  falcon_cg_token_research: {
    endpoint: 'composed: onchain token_price/token/pools + coins/{id}|markets',
    feeds: ['identity', 'market', 'liquidity', 'pools'],
  },
  falcon_cg_watchlist_monitor: {
    endpoint: 'composed: simple/price or onchain token_price',
    feeds: ['alerts', 'priceUsd', 'changeH24Pct', 'liquidity'],
  },
  falcon_cg_preswap_risk: {
    endpoint: 'composed: onchain pools/token_price (+ optional markets)',
    feeds: ['verdict', 'score', 'flags', 'liquidity', 'volatility'],
  },
};

/** Exposed for tests — returns null when the tool has no endpoint mapping. */
export function buildApiCallCitation(call: PlannedToolCall): ApiCallCitation | null {
  const meta = TOOL_ENDPOINT[call.tool as keyof typeof TOOL_ENDPOINT];
  if (!meta) return null;
  return {
    tool: call.tool,
    endpoint: meta.endpoint,
    feeds: meta.feeds,
    reason: call.reason,
    args: call.args,
  };
}

/** Phrases that read like trade clearance / suitability judgements. */
export const JUDGEMENT_LANGUAGE_RE =
  /\b(sufficient(?:ly)?(?:\s+for)?|safe(?:ty)?|recommend(?:ed|ation)?|should\s+buy|should\s+sell|buy\s+now|sell\s+now|stable\s+for\s+(?:the\s+)?(?:intended\s+)?swap|suitable(?:\s+for\s+swap)?|good\s+to\s+swap|ok\s+to\s+buy|cleared\s+to\s+trade|guaranteed|good\s+entry|entry\s+point|attractive|opportunity|consider\s+buying|consider\s+selling|worth\s+considering|should\s+you|buy\s+signal|sell\s+signal|strong\s+buy|strong\s+sell|ape\s+in|good\s+time\s+to\s+enter)\b/i;

const BANNED_ADVICE = /\b(safe to (buy|sell|swap)|you should (buy|sell)|buy now|sell now|guaranteed)\b/i;

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

/** Rewrite or strip suitability / recommendation language from answer text. */
export function scrubJudgementLanguage(text: string): string {
  return text
    .split('\n')
    .map((line) => {
      let next = line.replace(BANNED_ADVICE, '[observation only]');
      if (JUDGEMENT_LANGUAGE_RE.test(next)) {
        next = next
          .replace(/\bsufficient(?:ly)?(?:\s+for\s+(?:small(?:\s+to\s+medium)?\s+)?swaps?)?\b/gi, 'observed')
          .replace(/\bsafe(?:ty)?\b/gi, 'observed')
          .replace(/\brecommend(?:ed|ation)?\b/gi, 'observed')
          .replace(/\bshould\s+buy\b/gi, 'observed')
          .replace(/\bshould\s+sell\b/gi, 'observed')
          .replace(/\bstable\s+for\s+(?:the\s+)?(?:intended\s+)?swap(?:\s+size)?\b/gi, 'unchanged in the observed window')
          .replace(/\bsuitable\s+for\s+swap\b/gi, 'listed for observation')
          .replace(/\bgood\s+to\s+swap\b/gi, 'observed')
          .replace(/\bok\s+to\s+buy\b/gi, 'observed')
          .replace(/\bcleared\s+to\s+trade\b/gi, 'not trade clearance')
          .replace(/\bguaranteed\b/gi, 'not assured');
        if (JUDGEMENT_LANGUAGE_RE.test(next)) {
          next = `${next} [rewritten: observation only — no suitability judgement]`;
        }
      }
      return next;
    })
    .join('\n');
}

export function containsJudgementLanguage(text: string): boolean {
  return JUDGEMENT_LANGUAGE_RE.test(text) || BANNED_ADVICE.test(text);
}

async function enrichPlanWithMints(
  plan: AskPlan,
  client: CoinGeckoClient | null,
  offline: boolean,
): Promise<{ plan: AskPlan; resolutions: Array<Record<string, unknown>> }> {
  const resolutions: Array<Record<string, unknown>> = [];
  const calls: PlannedToolCall[] = [];

  for (const call of plan.calls) {
    const next = { ...call, args: { ...call.args } };
    const needsMint =
      (call.tool === 'falcon_cg_preswap_risk' ||
        call.tool === 'falcon_cg_onchain_token' ||
        call.tool === 'falcon_cg_token_research' ||
        call.tool === 'falcon_cg_coin_by_contract') &&
      !next.args.contractAddress &&
      typeof next.args.coinId === 'string';

    if (needsMint) {
      const resolved = await resolveSolanaMint(client, { coinId: String(next.args.coinId) }, { offline });
      resolutions.push({ tool: call.tool, ...resolved });
      if (resolved.contractAddress) {
        next.args.contractAddress = resolved.contractAddress;
        if (resolved.coinId) next.args.coinId = resolved.coinId;
      }
      if (resolved.note) {
        plan.notes = [...plan.notes, resolved.note];
      }
      if (call.tool === 'falcon_cg_preswap_risk' && resolved.contractAddress) {
        const alreadyHasOnchainForMint = plan.calls.some(
          (c) =>
            c.tool === 'falcon_cg_onchain_token' &&
            (c.args.contractAddress === resolved.contractAddress || c.args.coinId === next.args.coinId),
        );
        if (!alreadyHasOnchainForMint) {
          calls.push(next);
          // onchainTokenInputSchema is strict: contractAddress + network only (no coinId).
          calls.push({
            tool: 'falcon_cg_onchain_token',
            args: {
              contractAddress: resolved.contractAddress,
              network: 'solana',
            },
            reason: 'Onchain token/pools after mint resolution.',
          });
          continue;
        }
      }
    }
    calls.push(next);
  }

  return { plan: { ...plan, calls }, resolutions };
}

function synthesizeAnalystAnswer(
  plan: AskPlan,
  results: Array<Record<string, unknown>>,
  apiCalls: ApiCallCitation[],
  solanaResults: Array<Record<string, unknown>>,
  solanaSkipped: Record<string, unknown> | null,
  dataMode: AskDataMode,
): string {
  // Solana skip / mint resolution notes stay in structured fields only (plan.notes, solanaToolsSkipped).
  void apiCalls;
  void solanaResults;
  void solanaSkipped;
  const bundle = buildCitedFactsBundle(results, { notionalUsd: planNotionalUsd(plan, results) });
  const factsBlock = renderFactsBlock(bundle, plan.intent, { question: plan.question });
  return composeAnswer(null, factsBlock, dataMode);
}

const WRITER_SYSTEM_PROMPT = [
  'You write a short FalconOS Context paragraph only (2–4 sentences).',
  'Code will append a deterministic Facts block after your paragraph — you must not list numbers, prices, percentages, counts, verdicts, or placeholders.',
  'Name ONLY the source families listed in usedSourceFamilies for this answer. Do not invent markets quotes, social buzz, news, order books, or other feeds that are not listed.',
  'Allowed: which listed assets were looked up, the listed source families, that liquidity may be spread across pools when onchain pools are listed, and what a reader may want to inspect qualitatively.',
  'Forbidden: digits or superscripts; dates; Pool N; braces; slots like {{key}}; quantity phrases (dozen(s), hundred(s), thousand(s), million(s), billion(s), couple, double(d), twice, half, triple, a few, a pair of, a single) and cardinals one..twenty only when followed by pools/coins/tokens/stocks/assets/rows/holders; direction/magnitude words (rose, rise, rises, rising, fell, fall, falling, up, down, gained, lost, increase(d), decrease(d), surged, dropped, drop(s), jumped, plunged, rallied, slid, sliding, higher, lower, decline(d), uptick, ascending, positive, negative, gains, climbed, slumped, momentum, bullish, bearish, uptrend, downtrend, upward, downward, soared, tumbled, retreated, slipped, in the green, in the red); advice paraphrases (suitable, good entry, entry point, attractive, opportunity, consider buying/selling, worth considering, should you, buy/sell signal, strong buy/sell, ape in, good time to enter); verdict codes including spaced lowercase forms (LOW_CONCERN / low concern, ELEVATED, HIGH_CONCERN, INSUFFICIENT_DATA, MEDIUM_CONCERN). Do not invent market data / market quotes / CoinGecko markets unless listed in usedSourceFamilies. Do not invent social sentiment / social media / buzz unless listed.',
  'Compact window tokens 1h/24h/7d/30d are allowed as words only when no digit appears beside them.',
  'Never say sufficient, safe, recommend, should buy/sell, or clear a trade.',
  'Do not append attribution, disclaimer, Facts headings, or bullet lists of metrics.',
  'Example when usedSourceFamilies includes Falcon risk check and CoinGecko onchain pools: "This note reviews Jupiter using the Falcon risk check and CoinGecko onchain pool snapshots. Liquidity is distributed across pools on Solana. A reader may want to inspect pool concentration before any decision."',
].join(' ');

function planNotionalUsd(plan: AskPlan, results: Array<Record<string, unknown>>): number | null {
  for (const call of plan.calls) {
    if (typeof call.args.notionalUsd === 'number' && Number.isFinite(call.args.notionalUsd)) {
      return call.args.notionalUsd;
    }
  }
  for (const result of results) {
    const query = asRecord(result.query);
    if (query && typeof query.notionalUsd === 'number' && Number.isFinite(query.notionalUsd)) {
      return query.notionalUsd;
    }
    const metrics = asRecord(result.metrics);
    if (metrics && typeof metrics.notionalUsd === 'number' && Number.isFinite(metrics.notionalUsd)) {
      return metrics.notionalUsd;
    }
  }
  return null;
}

/** Strip attribution/NFA lines and a trailing bare Facts heading the writer sometimes emits. */
export function stripModelDisclosure(text: string): string {
  const lines = text
    .split('\n')
    .filter((line) => {
      const trimmed = line.trim();
      if (!trimmed) return true;
      if (/^data by coingecko api\b/i.test(trimmed)) return false;
      if (/^not financial advice\b/i.test(trimmed)) return false;
      return true;
    });
  // Drop trailing blank lines and a bare "Facts" / "Facts:" / "**Facts:**" heading.
  while (lines.length) {
    const last = lines[lines.length - 1]!.trim();
    if (!last) {
      lines.pop();
      continue;
    }
    if (/^\W*facts\W*$/i.test(last)) {
      lines.pop();
      continue;
    }
    break;
  }
  return lines.join('\n').trimEnd();
}

export type AskDataMode = 'fixture' | 'live';

/** Seal Context+Facts with live CoinGecko attribution or the fixture banner + fixture attribution. */
export function sealAskAnswer(body: string, dataMode: AskDataMode): string {
  const trimmed = body.trimEnd();
  if (dataMode === 'fixture') {
    return `${FIXTURE_DATA_BANNER}\n\n${trimmed}\n\n${FIXTURE_ATTRIBUTION}\n${NOT_FINANCIAL_ADVICE}`;
  }
  return `${trimmed}\n\n${COINGECKO_ATTRIBUTION} (${COINGECKO_API_URL}).\n${NOT_FINANCIAL_ADVICE}`;
}

function composeAnswer(
  context: string | null,
  factsBlock: string,
  dataMode: AskDataMode,
): string {
  const parts: string[] = [];
  if (context && context.trim()) {
    parts.push(`### Context`);
    parts.push(context.trim());
    parts.push('');
  }
  parts.push(factsBlock.trim());
  return sealAskAnswer(parts.join('\n'), dataMode);
}

async function maybeLlmAnswer(
  plan: AskPlan,
  results: Array<Record<string, unknown>>,
  apiCalls: ApiCallCitation[],
  fallback: string,
  offline: boolean,
): Promise<{ answer: string; writerMode: WriterMode; writerFallbackReason?: string }> {
  const dataMode: AskDataMode = offline || plan.mode === 'fixture' ? 'fixture' : 'live';
  const bundle = buildCitedFactsBundle(results, { notionalUsd: planNotionalUsd(plan, results) });
  const factsBlock = renderFactsBlock(bundle, plan.intent, { question: plan.question });
  const cleanFactsAnswer = composeAnswer(null, factsBlock, dataMode);

  if (dataMode === 'fixture') {
    // Fixture path: banner + fixture attribution; debug notes stay structured.
    return { answer: cleanFactsAnswer, writerMode: 'deterministic' };
  }
  const config = loadLlmConfig();
  // No writer configured: keep the deterministic facts-bearing note.
  if (!config) {
    return { answer: cleanFactsAnswer, writerMode: 'facts-only' };
  }
  const promptFacts = formatCitedFactsForPrompt(bundle);
  const todayISO = new Date().toISOString().slice(0, 10);
  try {
    const content = await chatText(config, [
      { role: 'system', content: WRITER_SYSTEM_PROMPT },
      {
        role: 'user',
        content: JSON.stringify({
          question: plan.question,
          intent: plan.intent,
          todayISO,
          assetLabels: promptFacts.assetLabels,
          usedSourceFamilies: promptFacts.usedSourceFamilies,
          sources: promptFacts.usedSourceFamilies,
          notes: promptFacts.notes,
          apiCalls: apiCalls.map((c) => ({ tool: c.tool, endpoint: c.endpoint, feeds: c.feeds, reason: c.reason })),
        }),
      },
    ]);
    const paragraph = stripModelDisclosure(content);
    // Never rewrite context into broken scrub phrases — drop the paragraph instead.
    if (scrubJudgementLanguage(paragraph) !== paragraph || containsJudgementLanguage(paragraph)) {
      return {
        answer: cleanFactsAnswer,
        writerMode: 'facts-only',
        writerFallbackReason: sanitizeFallbackReason(
          'Context contained judgement/advice language; facts block kept',
        ),
      };
    }
    const checked = validateContextParagraph(paragraph, {
      entityNames: bundle.entityNames,
      usedSourceFamilies: usedSourceFamilies(bundle),
    });
    if (!checked.ok) {
      return {
        answer: cleanFactsAnswer,
        writerMode: 'facts-only',
        writerFallbackReason: sanitizeFallbackReason(
          `Context failed validation (${checked.reason}); facts block kept`,
        ),
      };
    }
    return { answer: composeAnswer(paragraph, factsBlock, 'live'), writerMode: 'llm' };
  } catch (error) {
    return {
      answer: cleanFactsAnswer,
      writerMode: 'facts-only',
      writerFallbackReason: sanitizeFallbackReason(error),
    };
  }
}

const FIXTURE_ASSETS: Record<
  string,
  {
    coinId: string;
    symbol: string;
    name: string;
    mint: string;
    priceUsd: number;
    marketCapUsd: number;
    volumeH24Usd: number;
    totalReserveUsd: number;
    absChangeH24Pct: number;
    verdict: string;
    score: number;
  }
> = {
  'jupiter-exchange-solana': {
    coinId: 'jupiter-exchange-solana',
    symbol: 'jup',
    name: 'Jupiter',
    mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
    priceUsd: 0.82,
    marketCapUsd: 2_450_000_000,
    volumeH24Usd: 180_000_000,
    totalReserveUsd: 125_000_000,
    absChangeH24Pct: 4.2,
    verdict: 'LOW_CONCERN',
    score: 0,
  },
  bonk: {
    coinId: 'bonk',
    symbol: 'bonk',
    name: 'Bonk',
    mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
    priceUsd: 0.000021,
    marketCapUsd: 1_500_000_000,
    volumeH24Usd: 120_000_000,
    totalReserveUsd: 42_000_000,
    absChangeH24Pct: 9.5,
    verdict: 'ELEVATED',
    score: 35,
  },
  dogwifcoin: {
    coinId: 'dogwifcoin',
    symbol: 'wif',
    name: 'dogwifhat',
    mint: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm',
    priceUsd: 1.85,
    marketCapUsd: 1_800_000_000,
    volumeH24Usd: 90_000_000,
    totalReserveUsd: 55_000_000,
    absChangeH24Pct: 6.1,
    verdict: 'LOW_CONCERN',
    score: 10,
  },
  solana: {
    coinId: 'solana',
    symbol: 'sol',
    name: 'Solana',
    mint: 'So11111111111111111111111111111111111111112',
    priceUsd: 148.25,
    marketCapUsd: 70_000_000_000,
    volumeH24Usd: 2_500_000_000,
    totalReserveUsd: 800_000_000,
    absChangeH24Pct: 2.1,
    verdict: 'LOW_CONCERN',
    score: 0,
  },
};

function fixtureAssetFromArgs(args: Record<string, unknown>) {
  const coinId = typeof args.coinId === 'string' ? args.coinId : '';
  const mint = typeof args.contractAddress === 'string' ? args.contractAddress : '';
  if (coinId && FIXTURE_ASSETS[coinId]) return FIXTURE_ASSETS[coinId]!;
  const byMint = Object.values(FIXTURE_ASSETS).find((row) => row.mint === mint);
  if (byMint) return byMint;
  return null;
}

async function offlineToolResult(
  tool: keyof ToolSchemaMap,
  args: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const bundle = (await import('../fixtures/demo-bundle.json', { with: { type: 'json' } })).default as Record<
    string,
    Record<string, unknown>
  >;
  const asset = fixtureAssetFromArgs(args);
  const notionalUsd = typeof args.notionalUsd === 'number' ? args.notionalUsd : 500;
  const requested =
    (typeof args.coinId === 'string' && args.coinId) ||
    (typeof args.contractAddress === 'string' && args.contractAddress) ||
    'asset';

  if (tool === 'falcon_cg_preswap_risk') {
    if (!asset) {
      return withDisclosure({
        kind: 'preswap_risk_check',
        verdict: 'INSUFFICIENT_DATA',
        score: null,
        query: {
          contractAddress: typeof args.contractAddress === 'string' ? args.contractAddress : null,
          coinId: typeof args.coinId === 'string' ? args.coinId : null,
          notionalUsd,
        },
        resolutionNote: `No offline fixture for ${requested}; refusing Jupiter fallback.`,
        metrics: {
          totalReserveUsd: null,
          volumeH24Usd: null,
          absChangeH24Pct: null,
          notionalUsd,
        },
        flags: [{ code: 'FIXTURE_MISSING', reason: `Missing fixture for ${requested}` }],
      });
    }
    const pools = [
      {
        reserveUsd: asset.totalReserveUsd * 0.55,
        volumeH24Usd: asset.volumeH24Usd * 0.5,
        priceChangeH24Pct: asset.absChangeH24Pct,
      },
      {
        reserveUsd: asset.totalReserveUsd * 0.3,
        volumeH24Usd: asset.volumeH24Usd * 0.3,
        priceChangeH24Pct: asset.absChangeH24Pct * 0.5,
      },
      {
        reserveUsd: asset.totalReserveUsd * 0.15,
        volumeH24Usd: asset.volumeH24Usd * 0.2,
        priceChangeH24Pct: -Math.abs(asset.absChangeH24Pct) * 0.25,
      },
    ];
    return {
      ...bundle.risk,
      kind: 'preswap_risk_check',
      verdict: asset.verdict,
      score: asset.score,
      query: {
        contractAddress: asset.mint,
        coinId: asset.coinId,
        notionalUsd,
      },
      identity: {
        id: asset.coinId,
        symbol: asset.symbol,
        name: asset.name,
        priceUsd: asset.priceUsd,
      },
      resolutionNote: `Resolved ${asset.coinId} to Solana mint via fixture table.`,
      metrics: {
        totalReserveUsd: asset.totalReserveUsd,
        volumeH24Usd: asset.volumeH24Usd,
        changeH24Pct: asset.absChangeH24Pct,
        changeH1Pct: 0.6,
        absChangeH24Pct: Math.abs(asset.absChangeH24Pct),
        absChangeH1Pct: Math.abs(0.6),
        poolAgeHours: 9000,
        topPoolShare: 0.42,
        poolCount: pools.length,
        notionalUsd,
        notionalToReserve: notionalUsd / asset.totalReserveUsd,
      },
      liquidity: {
        totalReserveUsd: asset.totalReserveUsd,
        poolCount: pools.length,
        pools,
      },
    };
  }
  if (tool === 'falcon_cg_watchlist_monitor') return { ...bundle.watchlist };
  if (tool === 'falcon_cg_token_research') {
    if (!asset) {
      return withDisclosure({
        kind: 'token_research_report',
        identity: { id: null, symbol: null, name: null, contractAddress: null },
        market: {},
        liquidity: {},
        gaps: [`No offline fixture for ${requested}`],
        resolutionNote: `No offline fixture for ${requested}; refusing Jupiter fallback.`,
      });
    }
    const pools = [
      {
        reserveUsd: asset.totalReserveUsd * 0.55,
        volumeH24Usd: asset.volumeH24Usd * 0.5,
        priceChangeH24Pct: asset.absChangeH24Pct,
      },
      {
        reserveUsd: asset.totalReserveUsd * 0.3,
        volumeH24Usd: asset.volumeH24Usd * 0.3,
        priceChangeH24Pct: asset.absChangeH24Pct * 0.5,
      },
      {
        reserveUsd: asset.totalReserveUsd * 0.15,
        volumeH24Usd: asset.volumeH24Usd * 0.2,
        priceChangeH24Pct: -Math.abs(asset.absChangeH24Pct) * 0.25,
      },
    ];
    return {
      ...bundle.research,
      kind: 'token_research_report',
      identity: {
        id: asset.coinId,
        symbol: asset.symbol,
        name: asset.name,
        contractAddress: asset.mint,
      },
      market: {
        priceUsd: asset.priceUsd,
        marketCapUsd: asset.marketCapUsd,
        volumeH24Usd: asset.volumeH24Usd,
        changeH24Pct: asset.absChangeH24Pct,
      },
      liquidity: {
        totalReserveUsd: asset.totalReserveUsd,
        poolCount: pools.length,
        pools,
      },
      resolutionNote: `Resolved ${asset.coinId} to Solana mint via fixture table.`,
    };
  }
  if (tool === 'falcon_cg_simple_price') {
    return withDisclosure({
      kind: 'simple_price',
      prices: { solana: { usd: 148.25 }, bonk: { usd: 0.000021 }, dogwifcoin: { usd: 1.85 } },
    });
  }
  if (tool === 'falcon_cg_trending') {
    // 15 rows so deterministic fallback can prove it lists every coin (no top-10 cap).
    const trendingCoins = [
      { id: 'solana', name: 'Solana', symbol: 'sol', priceUsd: 148.25, marketCapUsd: 70_000_000_000, changeH24Pct: 2.1 },
      { id: 'bonk', name: 'Bonk', symbol: 'bonk', priceUsd: 0.000021, marketCapUsd: 1_500_000_000, changeH24Pct: 9.5 },
      { id: 'jupiter-exchange-solana', name: 'Jupiter', symbol: 'jup', priceUsd: 0.82, marketCapUsd: 2_450_000_000, changeH24Pct: 4.2 },
      { id: 'dogwifcoin', name: 'dogwifhat', symbol: 'wif', priceUsd: 1.85, marketCapUsd: 1_800_000_000, changeH24Pct: 6.1 },
      { id: 'raydium', name: 'Raydium', symbol: 'ray', priceUsd: 3.2, marketCapUsd: 900_000_000, changeH24Pct: -1.2 },
      { id: 'orca', name: 'Orca', symbol: 'orca', priceUsd: 2.4, marketCapUsd: 400_000_000, changeH24Pct: 0.8 },
      { id: 'pyth-network', name: 'Pyth Network', symbol: 'pyth', priceUsd: 0.35, marketCapUsd: 1_200_000_000, changeH24Pct: -0.5 },
      { id: 'jito-governance-token', name: 'Jito', symbol: 'jto', priceUsd: 2.1, marketCapUsd: 650_000_000, changeH24Pct: 1.4 },
      { id: 'render-token', name: 'Render', symbol: 'render', priceUsd: 7.5, marketCapUsd: 3_800_000_000, changeH24Pct: 3.3 },
      { id: 'helium', name: 'Helium', symbol: 'hnt', priceUsd: 5.1, marketCapUsd: 850_000_000, changeH24Pct: -2.2 },
      { id: 'wormhole', name: 'Wormhole', symbol: 'w', priceUsd: 0.28, marketCapUsd: 750_000_000, changeH24Pct: 0.4 },
      { id: 'tensor', name: 'Tensor', symbol: 'tnsr', priceUsd: 0.45, marketCapUsd: 120_000_000, changeH24Pct: 5.6 },
      { id: 'drift-protocol', name: 'Drift', symbol: 'drift', priceUsd: 0.55, marketCapUsd: 180_000_000, changeH24Pct: -0.9 },
      { id: 'marinade', name: 'Marinade', symbol: 'mnde', priceUsd: 0.12, marketCapUsd: 90_000_000, changeH24Pct: 1.1 },
      { id: 'nosana', name: 'Nosana', symbol: 'nos', priceUsd: 1.05, marketCapUsd: 85_000_000, changeH24Pct: 7.8 },
    ];
    return withDisclosure({
      kind: 'trending',
      trending: {
        coins: trendingCoins.map((item) => ({ item })),
      },
    });
  }
  if (tool === 'falcon_cg_tokenized_stocks') {
    // 12 rows so deterministic fallback can prove it lists every stock (no top-10 cap).
    const stockRows = [
      { id: 'ibm', symbol: 'IBM', name: 'IBM', price: 178.5 },
      { id: 'amazon', symbol: 'AMZN', name: 'Amazon', price: 198.25 },
      { id: 'apple', symbol: 'AAPL', name: 'Apple', price: 190.1 },
      { id: 'microsoft', symbol: 'MSFT', name: 'Microsoft', price: 420.4 },
      { id: 'nvidia', symbol: 'NVDA', name: 'NVIDIA', price: 880.2 },
      { id: 'tesla', symbol: 'TSLA', name: 'Tesla', price: 245.6 },
      { id: 'meta', symbol: 'META', name: 'Meta', price: 510.3 },
      { id: 'google', symbol: 'GOOGL', name: 'Alphabet', price: 175.8 },
      { id: 'netflix', symbol: 'NFLX', name: 'Netflix', price: 640.0 },
      { id: 'coinbase', symbol: 'COIN', name: 'Coinbase', price: 220.7 },
      { id: 'uber', symbol: 'UBER', name: 'Uber', price: 72.4 },
      { id: 'spotify', symbol: 'SPOT', name: 'Spotify', price: 330.9 },
    ];
    // Catalog is larger than the fetched markets page — answer reports both counts.
    const catalogExtra = Array.from({ length: 8 }, (_, i) => ({
      id: `catalog-extra-${i + 1}`,
      symbol: `X${i + 1}`,
      name: `Catalog Extra ${i + 1}`,
      asset_type: 'stock',
    }));
    return withDisclosure({
      kind: 'tokenized_stocks',
      list: [
        ...stockRows.map((row) => ({
          id: row.id,
          symbol: row.symbol,
          name: row.name,
          asset_type: 'stock',
        })),
        ...catalogExtra,
      ],
      markets: stockRows.map((row) => ({
        id: row.id,
        symbol: row.symbol,
        name: row.name,
        tokenized_market_data: { current_price: row.price },
      })),
      gaps: [],
    });
  }
  if (tool === 'falcon_cg_onchain_token' || tool === 'falcon_cg_coin_by_contract') {
    if (!asset) {
      return withDisclosure({
        kind: tool === 'falcon_cg_onchain_token' ? 'onchain_token' : 'coin_by_contract',
        gaps: [`No offline fixture for ${requested}`],
      });
    }
    const pools = [
      {
        type: 'pool',
        attributes: {
          reserve_in_usd: String(asset.totalReserveUsd * 0.55),
          volume_usd: { h24: String(asset.volumeH24Usd * 0.5) },
          price_change_percentage: { h24: String(asset.absChangeH24Pct), h1: '0.6' },
        },
      },
      {
        type: 'pool',
        attributes: {
          reserve_in_usd: String(asset.totalReserveUsd * 0.3),
          volume_usd: { h24: String(asset.volumeH24Usd * 0.3) },
          price_change_percentage: { h24: String(asset.absChangeH24Pct * 0.5) },
        },
      },
      {
        type: 'pool',
        attributes: {
          reserve_in_usd: String(asset.totalReserveUsd * 0.15),
          volume_usd: { h24: String(asset.volumeH24Usd * 0.2) },
          price_change_percentage: { h24: String(-Math.abs(asset.absChangeH24Pct) * 0.25) },
        },
      },
    ];
    return withDisclosure({
      kind: tool === 'falcon_cg_onchain_token' ? 'onchain_token' : 'coin_by_contract',
      identity: { symbol: asset.symbol, name: asset.name, id: asset.coinId },
      token: {
        data: {
          attributes: {
            symbol: asset.symbol,
            name: asset.name,
            address: asset.mint,
            price_usd: String(asset.priceUsd),
            market_cap_usd: String(asset.marketCapUsd),
            total_reserve_in_usd: String(asset.totalReserveUsd),
            volume_usd: { h24: String(asset.volumeH24Usd) },
            price_change_percentage: { h24: String(asset.absChangeH24Pct), h1: '0.6' },
          },
        },
        included: pools,
      },
    });
  }
  if (tool === 'falcon_cg_coin_markets') {
    const ids =
      typeof args.ids === 'string'
        ? args.ids.split(',').map((id) => id.trim()).filter(Boolean)
        : ['bonk', 'dogwifcoin'];
    return withDisclosure({
      kind: 'coin_markets',
      markets: ids.map((id) => {
        const row = FIXTURE_ASSETS[id] ?? {
          coinId: id,
          priceUsd: 1,
          marketCapUsd: 1_000_000,
          volumeH24Usd: 100_000,
        };
        return {
          id: row.coinId,
          symbol: 'symbol' in row ? row.symbol : id,
          current_price: row.priceUsd,
          market_cap: row.marketCapUsd,
          total_volume: row.volumeH24Usd,
          price_change_percentage_24h: 'absChangeH24Pct' in row ? row.absChangeH24Pct : null,
        };
      }),
    });
  }
  return withDisclosure({ kind: 'error', error: { code: 'FIXTURE_MISSING', message: `No offline fixture for ${tool}` } });
}

export async function runAskAgent(
  client: CoinGeckoClient | null,
  input: AskInput,
): Promise<Record<string, unknown>> {
  const question = input.question?.trim();
  if (!question) {
    throw new CoinGeckoError('CONFIG_ERROR', 'question is required');
  }

  // Resolve mode from env (FALCON_LLM_* → llm) unless the caller forces fixture/offline.
  // Codex is local-CLI only (allowCodex); public Mesh/MCP/demo routes never enable it.
  let mode: PlannerMode = input.offline
    ? 'fixture'
    : input.mode ?? resolvePlannerMode();
  if (mode === 'codex' && !input.allowCodex) {
    mode = 'heuristic';
  }
  let plan = await planQuestion(question, { mode, allowCodex: Boolean(input.allowCodex) });
  const offline = Boolean(input.offline) || mode === 'fixture' || !client;

  const enriched = await enrichPlanWithMints(plan, client, offline);
  plan = enriched.plan;

  const toolResults: Array<Record<string, unknown>> = [];
  const apiCalls: ApiCallCitation[] = [];

  const executedCalls: PlannedToolCall[] = [];
  for (const call of plan.calls) {
    const citation = buildApiCallCitation(call);
    if (!citation) {
      // Defense in depth: sanitizePlannedCalls should already drop these.
      plan.notes = [
        ...plan.notes,
        `Skipped unknown tool ${String(call.tool)} (no endpoint mapping).`,
      ];
      if (!plan.fallbackReason) {
        plan.fallbackReason = sanitizeFallbackReason(`Unknown tool ${String(call.tool)}`);
      }
      continue;
    }
    executedCalls.push(call);
    apiCalls.push(citation);
    if (offline) {
      toolResults.push(await offlineToolResult(call.tool, call.args));
    } else {
      try {
        toolResults.push(await dispatchCoinGeckoTool(call.tool, call.args, client!));
      } catch (error) {
        toolResults.push(
          withDisclosure({
            kind: 'error',
            error: {
              code: error instanceof CoinGeckoError ? error.code : 'TOOL_ERROR',
              message: error instanceof Error ? error.message : String(error),
            },
          }),
        );
      }
    }
  }
  plan.calls = executedCalls;

  const solanaResults: Array<Record<string, unknown>> = [];
  let solanaSkipped: Record<string, unknown> | null = null;
  const meshApiUrl =
    input.meshApiUrl === undefined
      ? (process.env.FALCON_MESH_API_URL || '').trim()
      : (input.meshApiUrl || '').trim();
  if (!offline && !meshApiUrl) {
    solanaSkipped = {
      reason: 'MESH_UNAVAILABLE',
      note:
        'Solana read-only suggestions skipped: FALCON_MESH_API_URL is not set. Start Mesh locally (see README Coingecko section) to enable them.',
      suggested: plan.solanaToolsSuggested.map((row) => row.tool),
    };
  } else {
    for (const suggested of plan.solanaToolsSuggested) {
      const outcome = await callSolanaReadonlyTool(suggested.tool, {}, { offline, meshApiUrl: meshApiUrl || undefined });
      solanaResults.push({ ...outcome, reason: suggested.reason });
    }
  }

  const dataMode: AskDataMode = offline ? 'fixture' : 'live';
  const deterministic = synthesizeAnalystAnswer(
    plan,
    toolResults,
    apiCalls,
    solanaResults,
    solanaSkipped,
    dataMode,
  );
  const { answer, writerMode, writerFallbackReason } = await maybeLlmAnswer(
    plan,
    toolResults,
    apiCalls,
    deterministic,
    offline,
  );

  const plannerMode = offline ? 'fixture' : plan.mode;
  const fallbackReason = plan.fallbackReason ?? writerFallbackReason ?? null;

  const labelledToolResults =
    dataMode === 'fixture'
      ? toolResults.map((row) =>
          row && typeof row === 'object' ? { ...row, attribution: FIXTURE_ATTRIBUTION } : row,
        )
      : toolResults;

  return {
    ...withDisclosure({
      kind: 'ask_answer',
      question,
      mode: plannerMode,
      plannerMode,
      writerMode,
      fallbackReason,
      answerMode: writerMode,
      intent: plan.intent,
      answer,
      dataMode,
      plan: {
        calls: plan.calls,
        solanaToolsSuggested: plan.solanaToolsSuggested,
        notes: plan.notes,
        fallbackReason: plan.fallbackReason ?? null,
      },
      mintResolutions: enriched.resolutions,
      apiCalls,
      toolResults: labelledToolResults,
      solanaToolResults: solanaResults,
      solanaToolsSkipped: solanaSkipped,
      executionReady: false,
    }),
    ...(dataMode === 'fixture' ? { attribution: FIXTURE_ATTRIBUTION } : {}),
  };
}
