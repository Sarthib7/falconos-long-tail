/**
 * Cited facts for ask answers: structured source-qualified metrics.
 * Code renders the Facts block; the LLM may only add a qualitative Context paragraph.
 */

export type CitedFactKind =
  | 'usd'
  | 'pct'
  | 'raw'
  | 'verdict'
  | 'label'
  | 'notional'
  | 'liquidity'
  | 'volume'
  | 'price'
  | 'marketCap'
  | 'change'
  | 'count'
  | 'score';

export type CitedFactSource =
  | 'markets'
  | 'onchain'
  | 'onchain_pool'
  | 'trending'
  | 'stocks'
  | 'plan'
  | 'risk'
  | 'simple';

export type CitedFactWindow = '1h' | '24h' | '7d' | '30d';

export interface CitedFact {
  /** Stable key, always source-qualified for price/mcap/volume/change. */
  key: string;
  /** Human display for MCP / structured consumers. */
  display: string;
  value: number | null;
  kind: CitedFactKind;
  source: CitedFactSource;
  asset?: string;
  /** Ticker symbol from tool data (e.g. MSTR), never an uppercased id. */
  ticker?: string;
  name?: string;
  /** Explicit window — never inferred from key substrings. */
  window?: CitedFactWindow;
  poolIndex?: number;
  text?: string | null;
  score?: number | null;
}

export interface CitedFactsBuild {
  facts: CitedFact[];
  aliases: Map<string, string>;
  entityNames: string[];
  /** Display ticker per asset prefix. */
  tickers: Map<string, string>;
  /** Display name per asset prefix. */
  names: Map<string, string>;
}

const VERDICT_WORDS = [
  'LOW_CONCERN',
  'MEDIUM_CONCERN',
  'ELEVATED',
  'HIGH_CONCERN',
  'INSUFFICIENT_DATA',
] as const;

/** Underscore or spaced forms, matched case-insensitively (e.g. "low concern"). */
const VERDICT_PROSE_RE = new RegExp(
  `\\b(?:${VERDICT_WORDS.map((w) => w.replace(/_/g, '[\\s_]+')).join('|')})\\b`,
  'i',
);

const UNIT_TOKEN_RE = /\b(?:24h|1h|7d|30d)\b/gi;

/** Cardinals one..twenty only reject when directly followed by a quantity noun. */
const CARDINAL_WORD =
  'one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty';

const QUANTITY_NOUN_FOR_CARDINAL = 'pools?|coins?|tokens?|stocks?|assets?|rows?|holders?';

const NUMBER_WORD_RE = new RegExp(
  `\\b(?:${CARDINAL_WORD})\\b(?=\\s+(?:${QUANTITY_NOUN_FOR_CARDINAL})\\b)|\\b(?:dozen|dozens|hundreds?|thousands?|millions?|billions?|couple|doubled?|twice|half|triple)\\b`,
  'i',
);

const QUANTITY_PHRASE_RE = /\b(?:a\s+few|a\s+pair\s+of|a\s+single)\b/i;

const DIRECTION_WORD_RE =
  /\b(?:rose|rise|rises|rising|fell|fall|falling|up|down|gained|lost|increased?|decreased?|surged|dropped|drops?|jumped|plunged|rallied|slid|sliding|higher|lower|declined?|uptick|ascending|positive|negative|gains|climbed|slumped|momentum|bullish|bearish|uptrend|downtrend|upward|downward|soared|tumbled|retreated|slipped)\b|in\s+the\s+green|in\s+the\s+red/i;

const ADVICE_PHRASE_RE =
  /\b(?:suitable|good\s+entry|entry\s+point|attractive|opportunity|consider\s+buying|consider\s+selling|worth\s+considering|should\s+you|buy\s+signal|sell\s+signal|strong\s+buy|strong\s+sell|ape\s+in|good\s+time\s+to\s+enter)\b/i;

const QUANTITY_NOUN =
  'pools?|coins?|tokens?|stocks?|rows?|assets?|holders?|dollars?|percent|entries|units';

/** Source-family terms rejected when that family was not used for this answer. */
const SOURCE_TERM_RULES: Array<{ family: 'markets' | 'onchain' | 'social' | 'news' | 'order_book' | 'holders'; re: RegExp }> = [
  // Bare "market"/"markets" alone are allowed (e.g. "market activity"); only explicit source phrases.
  {
    family: 'markets',
    re: /\b(?:market\s+data|market\s+quotes|markets\s+data|coingecko\s+markets|coins\/markets)\b/i,
  },
  { family: 'onchain', re: /\bonchain\b|\bpools?\b/i },
  // Bare "sentiment" / "market sentiment" allowed; bare "social" and "buzz" are claims.
  { family: 'social', re: /\bsocial\b|\bbuzz\b/i },
  { family: 'news', re: /\bnews\b/i },
  { family: 'order_book', re: /\border\s+books?\b/i },
  { family: 'holders', re: /\bholders?\b/i },
];

const COIN_ID_TO_SYMBOL: Record<string, string> = {
  'jupiter-exchange-solana': 'jup',
  bonk: 'bonk',
  solana: 'sol',
  bitcoin: 'btc',
  ethereum: 'eth',
  dogwifcoin: 'wif',
  raydium: 'ray',
  orca: 'orca',
  pyth_network: 'pyth',
  'pyth-network': 'pyth',
  jito_governance: 'jto',
  'jito-governance-token': 'jto',
};

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

/** Parse finite numbers from number or numeric string (reject non-finite). */
export function num(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value.replace(/,/g, ''));
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function formatUsd(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return 'n/a';
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  if (abs >= 1e12) return `${sign}$${(abs / 1e12).toFixed(abs >= 1e13 ? 1 : 2)}T`;
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(abs >= 1e10 ? 1 : 2)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(abs >= 1e7 ? 1 : 2)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(abs >= 1e4 ? 1 : 2)}K`;
  if (abs >= 1) return `${sign}$${abs.toFixed(2)}`;
  if (abs >= 0.0001) return `${sign}$${abs.toPrecision(3)}`;
  return `${sign}$${abs.toExponential(2)}`;
}

export function formatPct(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return 'n/a';
  return `${value >= 0 ? '+' : ''}${value.toFixed(2)}%`;
}

export function tokenizedStockPrice(item: Record<string, unknown>): number | null {
  if (typeof item.current_price === 'number' && Number.isFinite(item.current_price)) return item.current_price;
  if (typeof item.priceUsd === 'number' && Number.isFinite(item.priceUsd)) return item.priceUsd;
  const tmd = asRecord(item.tokenized_market_data);
  if (tmd && typeof tmd.current_price === 'number' && Number.isFinite(tmd.current_price)) {
    return tmd.current_price;
  }
  return num(tmd?.current_price);
}

export function slugKey(raw: string): string {
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return slug || 'asset';
}

function coinIdToSymbol(coinId: string | null | undefined): string | null {
  if (!coinId) return null;
  const raw = coinId.trim().toLowerCase();
  if (COIN_ID_TO_SYMBOL[raw]) return COIN_ID_TO_SYMBOL[raw];
  const underscored = raw.replace(/-/g, '_');
  if (COIN_ID_TO_SYMBOL[underscored]) return COIN_ID_TO_SYMBOL[underscored];
  return null;
}

function normalizeTicker(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  return raw.trim().toUpperCase();
}

function sourceParen(source: CitedFactSource, both: boolean): string {
  if (!both) return '';
  if (source === 'markets') return ' (markets)';
  if (source === 'onchain' || source === 'onchain_pool') return ' (onchain)';
  return '';
}

/** Build a compact display string for MCP consumers (not LLM prose). */
export function formatFactDisplay(input: {
  key: string;
  kind: CitedFactKind;
  source: CitedFactSource;
  value: number | null;
  ticker?: string;
  name?: string;
  window?: CitedFactWindow;
  poolIndex?: number;
  text?: string | null;
  score?: number | null;
  dualSource?: boolean;
}): string {
  const label = input.ticker || input.name || '';
  const win = input.window ?? '24h';
  const both = input.dualSource === true;
  switch (input.kind) {
    case 'price':
      return `${label} price${sourceParen(input.source, both)}: ${formatUsd(input.value)}`;
    case 'change':
      if (input.poolIndex != null) {
        return `pool ${input.poolIndex} ${win} change: ${formatPct(input.value)}`;
      }
      return `${win} change${sourceParen(input.source, both)}: ${formatPct(input.value)}`;
    case 'liquidity':
      if (input.poolIndex != null) return `pool ${input.poolIndex} reserves: ${formatUsd(input.value)}`;
      return `onchain reserves: ${formatUsd(input.value)}`;
    case 'volume':
      if (input.poolIndex != null) return `pool ${input.poolIndex} ${win} volume: ${formatUsd(input.value)}`;
      return `${win} volume${sourceParen(input.source, both)}: ${formatUsd(input.value)}`;
    case 'marketCap':
      return `market cap${sourceParen(input.source, both)}: ${formatUsd(input.value)}`;
    case 'notional':
      return `Swap size: ${formatUsd(input.value)}`;
    case 'verdict': {
      const verdict = String(input.text || '').trim() || 'INSUFFICIENT_DATA';
      const scorePart = input.score != null && Number.isFinite(input.score) ? ` (score ${input.score})` : '';
      return `Falcon risk verdict: ${verdict}${scorePart}`;
    }
    case 'score':
      return `risk score: ${input.value ?? 'n/a'}`;
    case 'count':
      if (input.key === 'stocks.fetched_count') return `rows fetched: ${input.value ?? 0}`;
      if (input.key === 'stocks.catalog_count') return `catalog rows: ${input.value ?? 0}`;
      if (input.key.endsWith('.pool_count')) return `pool count: ${input.value ?? 0}`;
      if (input.key === 'watchlist.alert_count') return `watchlist alerts: ${input.value ?? 0}`;
      return `${input.key}: ${input.value ?? 0}`;
    case 'label':
      return String(input.text || '').trim();
    default:
      if (input.value != null) return `${input.kind}: ${input.value}`;
      return String(input.text || '');
  }
}

export function resolveAssetPrefix(
  result: Record<string, unknown>,
  aliases: Map<string, string>,
): string {
  const query = asRecord(result.query) ?? {};
  const identity = asRecord(result.identity) ?? {};
  const tokenRoot = asRecord(result.token) ?? (String(result.kind || '') === 'onchain_token' ? result : null);
  const tokenAttrs =
    asRecord(asRecord(asRecord(tokenRoot)?.data)?.attributes) ?? asRecord(asRecord(tokenRoot)?.attributes);
  const coinId =
    typeof query.coinId === 'string' && query.coinId.trim()
      ? query.coinId.trim()
      : typeof identity.id === 'string' && identity.id.trim()
        ? identity.id.trim()
        : null;
  const symbolRaw =
    (typeof identity.symbol === 'string' && identity.symbol.trim()
      ? identity.symbol
      : typeof query.symbol === 'string' && query.symbol.trim()
        ? query.symbol
        : typeof tokenAttrs?.symbol === 'string' && tokenAttrs.symbol.trim()
          ? tokenAttrs.symbol
          : coinIdToSymbol(coinId)) || null;

  const canonical = slugKey(String(symbolRaw || coinId || query.contractAddress || result.kind || 'asset'));

  const aliasCandidates = new Set<string>();
  if (coinId) aliasCandidates.add(slugKey(coinId));
  if (symbolRaw) aliasCandidates.add(slugKey(symbolRaw));
  const mapped = coinIdToSymbol(coinId);
  if (mapped) aliasCandidates.add(slugKey(mapped));
  for (const a of aliasCandidates) {
    if (a && a !== canonical) aliases.set(a, canonical);
  }
  return canonical;
}

type PushPartial = Omit<CitedFact, 'display'> & {
  display?: string;
  text?: string | null;
  score?: number | null;
  poolIndex?: number;
  window?: CitedFactWindow;
  ticker?: string;
  name?: string;
};

function pushFact(
  facts: CitedFact[],
  byKey: Map<string, CitedFact>,
  partial: PushPartial,
  options: { allowZero?: boolean; overwrite?: boolean } = {},
): void {
  if (partial.kind === 'verdict' || partial.kind === 'label') {
    const text = String(partial.text || partial.display || '').trim();
    if (!text) return;
  } else {
    if (partial.value == null || !Number.isFinite(partial.value)) return;
    if (partial.value === 0 && !options.allowZero) return;
  }
  // Never overwrite a different source. Same-key overwrite only when explicitly allowed
  // (authoritative onchain_token beats pool-derived aggregates).
  if (byKey.has(partial.key) && !options.overwrite) return;
  if (byKey.has(partial.key) && options.overwrite) {
    const existing = byKey.get(partial.key)!;
    if (existing.source !== partial.source) return;
    const idx = facts.findIndex((f) => f.key === partial.key);
    if (idx >= 0) facts.splice(idx, 1);
    byKey.delete(partial.key);
  }

  const display =
    partial.display ??
    formatFactDisplay({
      key: partial.key,
      kind: partial.kind,
      source: partial.source,
      value: partial.value,
      ticker: partial.ticker,
      name: partial.name,
      window: partial.window,
      poolIndex: partial.poolIndex,
      text: partial.text,
      score: partial.score,
    });

  const fact: CitedFact = {
    key: partial.key,
    display,
    value: partial.value,
    kind: partial.kind,
    source: partial.source,
    asset: partial.asset,
    ticker: partial.ticker,
    name: partial.name,
    window: partial.window,
    poolIndex: partial.poolIndex,
    text: partial.text,
    score: partial.score,
  };
  byKey.set(partial.key, fact);
  facts.push(fact);
}

function catalogSize(list: unknown): number | null {
  if (Array.isArray(list)) return list.length;
  const root = asRecord(list);
  if (!root) return null;
  if (typeof root.total === 'number' && Number.isFinite(root.total)) return root.total;
  if (typeof root.count === 'number' && Number.isFinite(root.count)) return root.count;
  if (Array.isArray(root.data)) return root.data.length;
  if (Array.isArray(root.tokens)) return root.tokens.length;
  return null;
}

function extractTrendingCoins(result: Record<string, unknown>): unknown[] {
  const trendingRoot = asRecord(result.trending) ?? result;
  if (Array.isArray(asRecord(trendingRoot)?.coins)) return asRecord(trendingRoot)!.coins as unknown[];
  if (Array.isArray(result.coins)) return result.coins as unknown[];
  return [];
}

export function trendingItemMetrics(item: Record<string, unknown>): {
  priceUsd: number | null;
  marketCapUsd: number | null;
  changeH24Pct: number | null;
} {
  const data = asRecord(item.data) ?? asRecord(item.data_json);
  const priceUsd =
    num(item.priceUsd) ?? num(item.price_usd) ?? num(data?.price) ?? num(asRecord(data?.price)?.usd);
  const marketCapUsd =
    num(item.marketCapUsd) ??
    num(item.market_cap) ??
    num(data?.market_cap) ??
    num(asRecord(data?.market_cap)?.usd);
  const changeNested = asRecord(data?.price_change_percentage_24h);
  const changeH24Pct =
    num(item.changeH24Pct) ??
    num(item.price_change_percentage_24h) ??
    num(data?.price_change_percentage_24h) ??
    num(changeNested?.usd);
  return { priceUsd, marketCapUsd, changeH24Pct };
}

function extractPoolsFromLiquidity(liquidity: Record<string, unknown> | null): Array<Record<string, unknown>> {
  if (!liquidity) return [];
  return Array.isArray(liquidity.pools)
    ? (liquidity.pools as unknown[]).map((p) => asRecord(p)).filter((p): p is Record<string, unknown> => !!p)
    : [];
}

function extractPoolsFromOnchainToken(token: unknown): Array<Record<string, unknown>> {
  const root = asRecord(token);
  if (!root) return [];
  const pools: Array<Record<string, unknown>> = [];
  const included = Array.isArray(root.included) ? root.included : [];
  for (const item of included) {
    const row = asRecord(item);
    if (!row || row.type !== 'pool') continue;
    pools.push(asRecord(row.attributes) ?? row);
  }
  if (Array.isArray(root.pools)) {
    for (const p of root.pools) {
      const row = asRecord(p);
      if (row) pools.push(row);
    }
  }
  return pools;
}

function pushPools(
  facts: CitedFact[],
  byKey: Map<string, CitedFact>,
  asset: string,
  pools: Array<Record<string, unknown>>,
  ticker?: string,
): void {
  pools.forEach((pool, idx) => {
    const i = idx + 1;
    pushFact(facts, byKey, {
      key: `${asset}.pool.${i}.reserves`,
      value: num(pool.reserveUsd) ?? num(pool.reserve_in_usd),
      kind: 'liquidity',
      source: 'onchain_pool',
      asset,
      ticker,
      poolIndex: i,
    });
    pushFact(facts, byKey, {
      key: `${asset}.pool.${i}.volume_24h_usd`,
      value: num(pool.volumeH24Usd) ?? num(asRecord(pool.volume_usd)?.h24),
      kind: 'volume',
      source: 'onchain_pool',
      asset,
      ticker,
      window: '24h',
      poolIndex: i,
    });
    const poolChange =
      num(pool.priceChangeH24Pct) ?? num(asRecord(pool.price_change_percentage)?.h24);
    pushFact(
      facts,
      byKey,
      {
        key: `${asset}.pool.${i}.change_24h_pct`,
        value: poolChange,
        kind: 'change',
        source: 'onchain_pool',
        asset,
        ticker,
        window: '24h',
        poolIndex: i,
      },
      { allowZero: true },
    );
  });
}

function rememberEntity(names: Set<string>, value: unknown): void {
  if (typeof value !== 'string') return;
  const trimmed = value.trim();
  if (trimmed.length < 2) return;
  names.add(trimmed);
}

function rememberTicker(tickers: Map<string, string>, asset: string, raw: unknown): void {
  const t = normalizeTicker(raw);
  if (t && !tickers.has(asset)) tickers.set(asset, t);
}

function rememberName(names: Map<string, string>, asset: string, raw: unknown): void {
  if (typeof raw === 'string' && raw.trim() && !names.has(asset)) names.set(asset, raw.trim());
}

export function buildCitedFactsBundle(
  results: Array<Record<string, unknown>>,
  options: { notionalUsd?: number | null } = {},
): CitedFactsBuild {
  const facts: CitedFact[] = [];
  const byKey = new Map<string, CitedFact>();
  const aliases = new Map<string, string>();
  const entityNames = new Set<string>();
  const tickers = new Map<string, string>();
  const names = new Map<string, string>();
  /** Risk merged 24h changes applied only if no markets/onchain change was written. */
  const deferredRiskChange24 = new Map<string, { value: number; ticker?: string }>();

  const notional =
    options.notionalUsd != null && Number.isFinite(options.notionalUsd) ? options.notionalUsd : null;
  if (notional != null && notional !== 0) {
    pushFact(facts, byKey, {
      key: 'plan.notional_usd',
      value: notional,
      kind: 'notional',
      source: 'plan',
    });
  }

  for (const result of results) {
    const kind = String(result.kind || '');
    const query = asRecord(result.query) ?? {};
    const identity = asRecord(result.identity) ?? {};
    const asset = resolveAssetPrefix(result, aliases);
    const ticker =
      normalizeTicker(identity.symbol) ||
      normalizeTicker(query.symbol) ||
      normalizeTicker(coinIdToSymbol(typeof identity.id === 'string' ? identity.id : null)) ||
      normalizeTicker(asset);
    rememberEntity(entityNames, identity.name);
    rememberEntity(entityNames, identity.symbol);
    rememberEntity(entityNames, identity.id);
    rememberEntity(entityNames, query.coinId);
    rememberTicker(tickers, asset, ticker);
    rememberName(names, asset, identity.name);

    const scoreValue =
      num(asRecord(result.metrics)?.score) ?? (typeof result.score === 'number' ? result.score : null);

    if (typeof identity.name === 'string' && identity.name.trim()) {
      pushFact(facts, byKey, {
        key: `${asset}.name`,
        value: null,
        kind: 'label',
        source: 'risk',
        asset,
        ticker,
        name: identity.name.trim(),
        text: identity.name.trim(),
      });
    }

    if (typeof result.verdict === 'string' && result.verdict.trim()) {
      pushFact(facts, byKey, {
        key: `${asset}.verdict`,
        value: null,
        kind: 'verdict',
        source: 'risk',
        asset,
        ticker,
        name: names.get(asset),
        text: result.verdict.trim(),
        score: scoreValue,
      });
    }

    const metrics = asRecord(result.metrics);
    if (metrics) {
      pushFact(facts, byKey, {
        key: `${asset}.onchain.reserves`,
        value: num(metrics.totalReserveUsd),
        kind: 'liquidity',
        source: 'onchain',
        asset,
        ticker,
      });
      // Alias key kept for older consumers of liquidity_usd.
      pushFact(facts, byKey, {
        key: `${asset}.liquidity_usd`,
        value: num(metrics.totalReserveUsd),
        kind: 'liquidity',
        source: 'onchain',
        asset,
        ticker,
      });
      pushFact(facts, byKey, {
        key: `${asset}.onchain.volume_24h_usd`,
        value: num(metrics.volumeH24Usd),
        kind: 'volume',
        source: 'onchain',
        asset,
        ticker,
        window: '24h',
      });
      // Defer metrics.changeH24Pct — it merges pool+markets; apply only if still missing later.
      const merged24 = num(metrics.changeH24Pct);
      if (merged24 != null) deferredRiskChange24.set(asset, { value: merged24, ticker });
      const h1 = num(metrics.changeH1Pct);
      pushFact(
        facts,
        byKey,
        {
          key: `${asset}.onchain.change_1h_pct`,
          value: h1,
          kind: 'change',
          source: 'onchain',
          asset,
          ticker,
          window: '1h',
        },
        { allowZero: true },
      );
      pushFact(
        facts,
        byKey,
        {
          key: `${asset}.pool_count`,
          value: num(metrics.poolCount),
          kind: 'count',
          source: 'onchain',
          asset,
          ticker,
        },
        { allowZero: true },
      );
      pushFact(facts, byKey, {
        key: `${asset}.notional_usd`,
        value: num(metrics.notionalUsd) ?? num(query.notionalUsd),
        kind: 'notional',
        source: 'plan',
        asset,
        ticker,
      });
    }

    if (identity && num(identity.priceUsd) != null) {
      pushFact(facts, byKey, {
        key: `${asset}.onchain.price_usd`,
        value: num(identity.priceUsd),
        kind: 'price',
        source: 'onchain',
        asset,
        ticker,
      });
    }

    // Research composed `market` — sourced from coins/markets (and simple); never overwrite onchain keys.
    const market = asRecord(result.market);
    if (market) {
      pushFact(facts, byKey, {
        key: `${asset}.markets.price_usd`,
        value: num(market.priceUsd) ?? num(market.current_price),
        kind: 'price',
        source: 'markets',
        asset,
        ticker,
      });
      pushFact(facts, byKey, {
        key: `${asset}.markets.market_cap_usd`,
        value: num(market.marketCapUsd) ?? num(market.market_cap),
        kind: 'marketCap',
        source: 'markets',
        asset,
        ticker,
      });
      pushFact(facts, byKey, {
        key: `${asset}.markets.volume_24h_usd`,
        value: num(market.volumeH24Usd) ?? num(market.total_volume),
        kind: 'volume',
        source: 'markets',
        asset,
        ticker,
        window: '24h',
      });
      const researchChange = num(market.changeH24Pct) ?? num(market.price_change_percentage_24h);
      pushFact(
        facts,
        byKey,
        {
          key: `${asset}.markets.change_24h_pct`,
          value: researchChange,
          kind: 'change',
          source: 'markets',
          asset,
          ticker,
          window: '24h',
        },
        { allowZero: true },
      );
    }

    const liquidity = asRecord(result.liquidity);
    if (liquidity) {
      pushFact(facts, byKey, {
        key: `${asset}.onchain.reserves`,
        value: num(liquidity.totalReserveUsd),
        kind: 'liquidity',
        source: 'onchain',
        asset,
        ticker,
      });
      pushFact(facts, byKey, {
        key: `${asset}.liquidity_usd`,
        value: num(liquidity.totalReserveUsd),
        kind: 'liquidity',
        source: 'onchain',
        asset,
        ticker,
      });
      const poolCount = num(liquidity.poolCount);
      if (poolCount != null) {
        pushFact(
          facts,
          byKey,
          {
            key: `${asset}.pool_count`,
            value: poolCount,
            kind: 'count',
            source: 'onchain',
            asset,
            ticker,
          },
          { allowZero: true },
        );
      }
      const liqPools = extractPoolsFromLiquidity(liquidity);
      pushPools(facts, byKey, asset, liqPools, ticker);
      // Aggregate onchain 24h change once from the top pool when no onchain_token row set it.
      if (liqPools[0]) {
        const topChange =
          num(liqPools[0].priceChangeH24Pct) ?? num(asRecord(liqPools[0].price_change_percentage)?.h24);
        pushFact(
          facts,
          byKey,
          {
            key: `${asset}.onchain.change_24h_pct`,
            value: topChange,
            kind: 'change',
            source: 'onchain',
            asset,
            ticker,
            window: '24h',
          },
          { allowZero: true },
        );
      }
    }

    const onchainMeta = asRecord(result.onchain);
    if (onchainMeta) {
      pushFact(facts, byKey, {
        key: `${asset}.onchain.market_cap_usd`,
        value: num(onchainMeta.fdvUsd) ?? num(onchainMeta.fdv_usd) ?? num(onchainMeta.market_cap_usd),
        kind: 'marketCap',
        source: 'onchain',
        asset,
        ticker,
      });
    }

    if (kind === 'onchain_token') {
      const token = result.token ?? result;
      const data =
        asRecord(asRecord(asRecord(token)?.data)?.attributes) ?? asRecord(asRecord(token)?.attributes);
      const tokenTicker =
        normalizeTicker(data?.symbol) || ticker || normalizeTicker(asset);
      rememberTicker(tickers, asset, tokenTicker);
      if (data) {
        rememberName(names, asset, data.name);
        const auth = { overwrite: true as const };
        pushFact(
          facts,
          byKey,
          {
            key: `${asset}.onchain.price_usd`,
            value: num(data.price_usd),
            kind: 'price',
            source: 'onchain',
            asset,
            ticker: tokenTicker,
          },
          auth,
        );
        pushFact(
          facts,
          byKey,
          {
            key: `${asset}.onchain.market_cap_usd`,
            value: num(data.market_cap_usd) ?? num(data.fdv_usd),
            kind: 'marketCap',
            source: 'onchain',
            asset,
            ticker: tokenTicker,
          },
          auth,
        );
        const onchainChange =
          num(asRecord(data.price_change_percentage)?.h24) ?? num(data.price_change_percentage_24h);
        pushFact(
          facts,
          byKey,
          {
            key: `${asset}.onchain.change_24h_pct`,
            value: onchainChange,
            kind: 'change',
            source: 'onchain',
            asset,
            ticker: tokenTicker,
            window: '24h',
          },
          { allowZero: true, overwrite: true },
        );
        const onchainH1 = num(asRecord(data.price_change_percentage)?.h1);
        pushFact(
          facts,
          byKey,
          {
            key: `${asset}.onchain.change_1h_pct`,
            value: onchainH1,
            kind: 'change',
            source: 'onchain',
            asset,
            ticker: tokenTicker,
            window: '1h',
          },
          { allowZero: true, overwrite: true },
        );
        pushFact(
          facts,
          byKey,
          {
            key: `${asset}.onchain.reserves`,
            value: num(data.total_reserve_in_usd),
            kind: 'liquidity',
            source: 'onchain',
            asset,
            ticker: tokenTicker,
          },
          auth,
        );
        pushFact(
          facts,
          byKey,
          {
            key: `${asset}.liquidity_usd`,
            value: num(data.total_reserve_in_usd),
            kind: 'liquidity',
            source: 'onchain',
            asset,
            ticker: tokenTicker,
          },
          auth,
        );
        pushFact(
          facts,
          byKey,
          {
            key: `${asset}.onchain.volume_24h_usd`,
            value: num(asRecord(data.volume_usd)?.h24),
            kind: 'volume',
            source: 'onchain',
            asset,
            ticker: tokenTicker,
            window: '24h',
          },
          auth,
        );
      }
      pushPools(facts, byKey, asset, extractPoolsFromOnchainToken(token), tokenTicker);
    }

    // ONLY /coins/markets rows may write *.markets.* from this path (alongside research market block).
    if (kind === 'coin_markets') {
      const markets = Array.isArray(result.markets) ? result.markets : [];
      markets.forEach((row) => {
        const item = asRecord(row);
        if (!item) return;
        const id = slugKey(
          String(coinIdToSymbol(String(item.id || '')) || item.symbol || item.id || item.name || 'market'),
        );
        const rowTicker = normalizeTicker(item.symbol) || normalizeTicker(coinIdToSymbol(String(item.id || ''))) || normalizeTicker(id);
        rememberEntity(entityNames, item.name);
        rememberEntity(entityNames, item.symbol);
        rememberEntity(entityNames, item.id);
        rememberTicker(tickers, id, rowTicker);
        rememberName(names, id, item.name);
        if (typeof item.id === 'string') {
          const idSlug = slugKey(item.id);
          if (idSlug !== id) aliases.set(idSlug, id);
        }
        const marketsAuth = { overwrite: true as const };
        pushFact(
          facts,
          byKey,
          {
            key: `${id}.markets.price_usd`,
            value: num(item.current_price) ?? tokenizedStockPrice(item),
            kind: 'price',
            source: 'markets',
            asset: id,
            ticker: rowTicker,
            name: typeof item.name === 'string' ? item.name : undefined,
          },
          marketsAuth,
        );
        pushFact(
          facts,
          byKey,
          {
            key: `${id}.markets.market_cap_usd`,
            value: num(item.market_cap),
            kind: 'marketCap',
            source: 'markets',
            asset: id,
            ticker: rowTicker,
          },
          marketsAuth,
        );
        pushFact(
          facts,
          byKey,
          {
            key: `${id}.markets.volume_24h_usd`,
            value: num(item.total_volume),
            kind: 'volume',
            source: 'markets',
            asset: id,
            ticker: rowTicker,
            window: '24h',
          },
          marketsAuth,
        );
        pushFact(
          facts,
          byKey,
          {
            key: `${id}.markets.change_24h_pct`,
            value: num(item.price_change_percentage_24h),
            kind: 'change',
            source: 'markets',
            asset: id,
            ticker: rowTicker,
            window: '24h',
          },
          { allowZero: true, overwrite: true },
        );
      });
    }

    if (kind === 'tokenized_stocks') {
      const list = result.list;
      const marketRows = Array.isArray(result.markets) ? result.markets : [];
      pushFact(
        facts,
        byKey,
        {
          key: 'stocks.fetched_count',
          value: marketRows.length,
          kind: 'count',
          source: 'stocks',
        },
        { allowZero: true },
      );
      const catalog = catalogSize(list);
      if (catalog != null) {
        pushFact(
          facts,
          byKey,
          {
            key: 'stocks.catalog_count',
            value: catalog,
            kind: 'count',
            source: 'stocks',
          },
          { allowZero: true },
        );
      }
      for (const row of marketRows) {
        const item = asRecord(row);
        if (!item) continue;
        const id = slugKey(String(item.id || item.symbol || item.name || 'stock'));
        const rowTicker = normalizeTicker(item.symbol) || normalizeTicker(id);
        rememberEntity(entityNames, item.name);
        rememberEntity(entityNames, item.symbol);
        rememberEntity(entityNames, item.id);
        rememberTicker(tickers, id, rowTicker);
        rememberName(names, id, item.name);
        const price = tokenizedStockPrice(item);
        pushFact(facts, byKey, {
          key: `stocks.${id}.price_usd`,
          value: price,
          kind: 'price',
          source: 'stocks',
          asset: id,
          ticker: rowTicker,
          name: typeof item.name === 'string' ? item.name : undefined,
        });
        if (typeof item.name === 'string' && item.name.trim()) {
          pushFact(facts, byKey, {
            key: `stocks.${id}.name`,
            value: null,
            kind: 'label',
            source: 'stocks',
            asset: id,
            ticker: rowTicker,
            name: item.name.trim(),
            text: item.name.trim(),
          });
        }
      }
    }

    const prices = asRecord(result.prices);
    if (prices) {
      for (const [id, row] of Object.entries(prices)) {
        const entry = asRecord(row);
        const price = entry ? num(entry.usd) : num(row);
        const prefix = slugKey(coinIdToSymbol(id) || id);
        const idSlug = slugKey(id);
        if (idSlug !== prefix) aliases.set(idSlug, prefix);
        const t = normalizeTicker(coinIdToSymbol(id) || id);
        rememberTicker(tickers, prefix, t);
        pushFact(facts, byKey, {
          key: `${prefix}.simple.price_usd`,
          value: price,
          kind: 'price',
          source: 'simple',
          asset: prefix,
          ticker: t,
        });
      }
    }

    if (kind === 'trending' || asRecord(result.trending)) {
      extractTrendingCoins(result).forEach((row, index) => {
        const item = asRecord(asRecord(row)?.item) ?? asRecord(row);
        if (!item) return;
        const id = slugKey(String(item.id || item.symbol || item.name || 'trending'));
        const rowTicker = normalizeTicker(item.symbol) || normalizeTicker(id);
        rememberEntity(entityNames, item.name);
        rememberEntity(entityNames, item.symbol);
        rememberTicker(tickers, id, rowTicker);
        rememberName(names, id, item.name);
        if (typeof item.name === 'string' && item.name.trim()) {
          pushFact(facts, byKey, {
            key: `trending.${id}.name`,
            value: null,
            kind: 'label',
            source: 'trending',
            asset: id,
            ticker: rowTicker,
            name: item.name.trim(),
            text: item.name.trim(),
          });
        }
        // Preserve API order via ordinal fact for renderer.
        pushFact(
          facts,
          byKey,
          {
            key: `trending.${id}.rank`,
            value: index + 1,
            kind: 'count',
            source: 'trending',
            asset: id,
            ticker: rowTicker,
          },
          { allowZero: false },
        );
        const { priceUsd, marketCapUsd, changeH24Pct } = trendingItemMetrics(item);
        pushFact(facts, byKey, {
          key: `trending.${id}.price_usd`,
          value: priceUsd,
          kind: 'price',
          source: 'trending',
          asset: id,
          ticker: rowTicker,
          name: typeof item.name === 'string' ? item.name : undefined,
        });
        pushFact(facts, byKey, {
          key: `trending.${id}.market_cap_usd`,
          value: marketCapUsd,
          kind: 'marketCap',
          source: 'trending',
          asset: id,
          ticker: rowTicker,
        });
        pushFact(
          facts,
          byKey,
          {
            key: `trending.${id}.change_24h_pct`,
            value: changeH24Pct,
            kind: 'change',
            source: 'trending',
            asset: id,
            ticker: rowTicker,
            window: '24h',
          },
          { allowZero: true },
        );
      });
    }

    if (kind === 'watchlist_monitor') {
      const alertCount = num(result.alertCount);
      if (alertCount != null) {
        pushFact(
          facts,
          byKey,
          {
            key: 'watchlist.alert_count',
            value: alertCount,
            kind: 'count',
            source: 'markets',
          },
          { allowZero: true },
        );
      }
    }
  }

  for (const [asset, row] of deferredRiskChange24) {
    const hasMarkets = byKey.has(`${asset}.markets.change_24h_pct`);
    const hasOnchain = byKey.has(`${asset}.onchain.change_24h_pct`);
    if (!hasMarkets && !hasOnchain) {
      pushFact(
        facts,
        byKey,
        {
          key: `${asset}.onchain.change_24h_pct`,
          value: row.value,
          kind: 'change',
          source: 'onchain',
          asset,
          ticker: row.ticker,
          window: '24h',
        },
        { allowZero: true },
      );
    }
  }

  // Refresh displays with dual-source awareness and stable tickers/names.
  for (const fact of facts) {
    if (!fact.asset) continue;
    if (!fact.ticker && tickers.has(fact.asset)) fact.ticker = tickers.get(fact.asset);
    if (!fact.name && names.has(fact.asset)) fact.name = names.get(fact.asset);
  }
  for (const fact of facts) {
    if (fact.kind === 'label' || fact.kind === 'verdict' || fact.kind === 'notional' || fact.kind === 'count') {
      // still refresh dual-source labels for metrics
    }
    if (!fact.asset) continue;
    const hasMarkets = facts.some(
      (f) => f.asset === fact.asset && f.source === 'markets' && ['price', 'marketCap', 'volume', 'change'].includes(f.kind),
    );
    const hasOnchain = facts.some(
      (f) =>
        f.asset === fact.asset &&
        (f.source === 'onchain' || f.source === 'onchain_pool') &&
        ['price', 'marketCap', 'volume', 'change'].includes(f.kind),
    );
    const dual = hasMarkets && hasOnchain && ['price', 'marketCap', 'volume', 'change'].includes(fact.kind);
    if (['price', 'marketCap', 'volume', 'change', 'liquidity', 'verdict', 'notional', 'count'].includes(fact.kind)) {
      fact.display = formatFactDisplay({
        key: fact.key,
        kind: fact.kind,
        source: fact.source,
        value: fact.value,
        ticker: fact.ticker,
        name: fact.name,
        window: fact.window,
        poolIndex: fact.poolIndex,
        text: fact.text,
        score: fact.score,
        dualSource: dual,
      });
    }
  }

  const expanded = new Map<string, string>(aliases);
  for (const [aliasPrefix, canonicalPrefix] of aliases) {
    for (const fact of facts) {
      if (fact.key === canonicalPrefix || fact.key.startsWith(`${canonicalPrefix}.`)) {
        const suffix = fact.key === canonicalPrefix ? '' : fact.key.slice(canonicalPrefix.length);
        expanded.set(`${aliasPrefix}${suffix}`, fact.key);
      }
    }
  }

  for (const fact of facts) {
    if (fact.kind === 'label') rememberEntity(entityNames, fact.text || fact.display);
    if (fact.ticker) rememberEntity(entityNames, fact.ticker);
    if (fact.name) rememberEntity(entityNames, fact.name);
  }

  return {
    facts,
    aliases: expanded,
    entityNames: [...entityNames].sort((a, b) => b.length - a.length),
    tickers,
    names,
  };
}

export function buildCitedFacts(
  results: Array<Record<string, unknown>>,
  options: { notionalUsd?: number | null } = {},
): CitedFact[] {
  return buildCitedFactsBundle(results, options).facts;
}

export type UsedSourceFamily = 'markets' | 'onchain' | 'trending' | 'stocks' | 'risk';

/** Compact source-family flags actually present in citedFacts. */
export function usedSourceFamilies(bundle: CitedFactsBuild): Set<UsedSourceFamily> {
  const used = new Set<UsedSourceFamily>();
  for (const f of bundle.facts) {
    if (f.source === 'markets' || f.source === 'simple') used.add('markets');
    if (f.source === 'onchain' || f.source === 'onchain_pool') used.add('onchain');
    if (f.source === 'trending') used.add('trending');
    if (f.source === 'stocks') used.add('stocks');
    if (f.source === 'risk') used.add('risk');
  }
  return used;
}

/** Human labels for the prompt — only families that contributed facts. */
export function describeUsedSources(bundle: CitedFactsBuild): string[] {
  const used = usedSourceFamilies(bundle);
  const labels: string[] = [];
  if (used.has('risk')) labels.push('Falcon risk check');
  if (used.has('markets')) labels.push('CoinGecko markets');
  if (used.has('onchain')) labels.push('CoinGecko onchain pools');
  if (used.has('trending')) labels.push('CoinGecko trending search');
  if (used.has('stocks')) labels.push('CoinGecko tokenized stocks');
  return labels;
}

export function formatCitedFactsForPrompt(bundle: CitedFactsBuild): {
  assetLabels: string[];
  sources: string[];
  usedSourceFamilies: string[];
  notes: string[];
} {
  const assetLabels = [
    ...new Set(
      bundle.facts
        .filter((f) => f.name || f.ticker)
        .map((f) => (f.name && f.ticker ? `${f.name} (${f.ticker})` : f.name || f.ticker || ''))
        .filter(Boolean),
    ),
  ];
  const usedSourceFamiliesList = describeUsedSources(bundle);
  return {
    assetLabels,
    sources: usedSourceFamiliesList,
    usedSourceFamilies: usedSourceFamiliesList,
    notes: [
      'Write a short Context paragraph only (2–4 sentences).',
      'Name ONLY the source families listed in usedSourceFamilies — never invent markets, social, news, or other feeds.',
      'No digits, no slots, no direction or quantity words, no verdict codes, no advice.',
      'Code will append a deterministic Facts block after your paragraph.',
    ],
  };
}

export function formatCitedFactsTable(
  facts: CitedFact[],
): Array<{
  key: string;
  display: string;
  kind: CitedFactKind;
  source: CitedFactSource;
  value: number | null;
  window?: CitedFactWindow;
}> {
  return facts.map((f) => ({
    key: f.key,
    display: f.display,
    kind: f.kind,
    source: f.source,
    value: f.value,
    window: f.window,
  }));
}

export function collectCitedDisplayValues(results: Array<Record<string, unknown>>): string[] {
  return [...new Set(buildCitedFacts(results).map((f) => f.display).filter(Boolean))];
}

export function factsByKey(facts: CitedFact[], aliases?: Map<string, string>): Map<string, CitedFact> {
  const map = new Map(facts.map((f) => [f.key, f]));
  if (aliases) {
    for (const [alias, canonical] of aliases) {
      const fact = map.get(canonical);
      if (fact && !map.has(alias)) map.set(alias, fact);
    }
  }
  return map;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Mask entity names case-insensitively with word boundaries.
 * Do not mask when the name is immediately followed by a quantity noun (e.g. "1inch pools").
 */
export function maskExactEntityNames(text: string, entityNames: string[]): string {
  let out = text;
  for (const name of [...entityNames].sort((a, b) => b.length - a.length)) {
    if (!name.trim()) continue;
    const re = new RegExp(`\\b${escapeRegExp(name)}\\b(?!\\s+(?:${QUANTITY_NOUN})\\b)`, 'gi');
    out = out.replace(re, (match) => ' '.repeat(Math.max(1, match.length)));
  }
  return out;
}

export interface ContextValidationResult {
  ok: boolean;
  reason?: string;
}

/** Context-paragraph validator: qualitative prose only. */
export function validateContextParagraph(
  answer: string,
  options: {
    entityNames?: string[];
    usedSourceFamilies?: Iterable<UsedSourceFamily | string>;
  } = {},
): ContextValidationResult {
  const entityNames = options.entityNames ?? [];
  const used = new Set(
    [...(options.usedSourceFamilies ?? [])].map((s) => String(s).toLowerCase()),
  );
  // Human prompt labels also count as allowing the underlying family.
  if ([...used].some((s) => /markets/i.test(s))) used.add('markets');
  if ([...used].some((s) => /onchain/i.test(s))) used.add('onchain');
  if ([...used].some((s) => /trending/i.test(s))) used.add('trending');
  if ([...used].some((s) => /tokenized stocks|stocks/i.test(s))) used.add('stocks');
  if ([...used].some((s) => /risk/i.test(s))) used.add('risk');

  const body = answer
    .split('\n')
    .filter((line) => !/^data by coingecko api\b/i.test(line.trim()) && !/^not financial advice\b/i.test(line.trim()))
    .join('\n')
    .trim();

  if (!body) return { ok: false, reason: 'empty_context' };
  if (/\{\{|\}\}|[{}]/.test(body)) return { ok: false, reason: 'braces_in_context' };

  let prose = maskExactEntityNames(body, entityNames);
  prose = prose.replace(UNIT_TOKEN_RE, ' ');

  if (/\p{Nd}/u.test(prose)) return { ok: false, reason: 'raw_digit_in_prose' };
  if (/[⁰¹²³⁴⁵⁶⁷⁸⁹₀₁₂₃₄₅₆₇₈₉]/.test(prose)) return { ok: false, reason: 'superscript_digit' };
  if (NUMBER_WORD_RE.test(prose) || QUANTITY_PHRASE_RE.test(prose)) {
    return { ok: false, reason: 'number_word_in_prose' };
  }
  if (DIRECTION_WORD_RE.test(prose)) return { ok: false, reason: 'direction_word_in_prose' };
  if (ADVICE_PHRASE_RE.test(prose)) return { ok: false, reason: 'advice_in_prose' };

  for (const rule of SOURCE_TERM_RULES) {
    if (used.has(rule.family)) continue;
    if (rule.re.test(prose)) return { ok: false, reason: `unsourced_claim:${rule.family}` };
  }

  if (VERDICT_PROSE_RE.test(body)) {
    return { ok: false, reason: 'verdict_outside_slot' };
  }

  return { ok: true };
}

function factValue(facts: CitedFact[], key: string): number | null {
  const f = facts.find((row) => row.key === key);
  return f?.value ?? null;
}

function fact(facts: CitedFact[], key: string): CitedFact | undefined {
  return facts.find((row) => row.key === key);
}

function assetPrefixes(facts: CitedFact[], exclude: Set<string> = new Set(['plan', 'stocks', 'watchlist', 'trending'])): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const f of facts) {
    if (!f.asset) continue;
    if (exclude.has(f.asset)) continue;
    if (f.key.startsWith('trending.') || f.key.startsWith('stocks.')) continue;
    if (seen.has(f.asset)) continue;
    seen.add(f.asset);
    out.push(f.asset);
  }
  return out;
}

/** Order compare assets by first mention in the question (ticker, name, or slug). */
export function orderAssetsByQuestion(
  assets: string[],
  bundle: CitedFactsBuild,
  question: string,
): string[] {
  if (!question.trim() || assets.length < 2) return assets;
  const q = question.toLowerCase();
  const scored = assets.map((asset) => {
    const candidates = new Set<string>();
    candidates.add(asset.toLowerCase());
    const ticker = (bundle.tickers.get(asset) || '').toLowerCase();
    const name = (bundle.names.get(asset) || '').toLowerCase();
    if (ticker) candidates.add(ticker);
    if (name) candidates.add(name);
    for (const f of bundle.facts) {
      if (f.asset !== asset) continue;
      if (f.ticker) candidates.add(f.ticker.toLowerCase());
      if (f.name) candidates.add(f.name.toLowerCase());
    }
    let best = Number.POSITIVE_INFINITY;
    for (const c of candidates) {
      if (!c) continue;
      const idx = q.indexOf(c);
      if (idx >= 0 && idx < best) best = idx;
    }
    return { asset, best };
  });
  scored.sort((a, b) => a.best - b.best || assets.indexOf(a.asset) - assets.indexOf(b.asset));
  return scored.map((row) => row.asset);
}

function dualSources(facts: CitedFact[], asset: string, kind: CitedFactKind): boolean {
  const hasM = facts.some((f) => f.asset === asset && f.source === 'markets' && f.kind === kind);
  const hasO = facts.some((f) => f.asset === asset && f.source === 'onchain' && f.kind === kind);
  return hasM && hasO;
}

/** Always source-label markets/onchain metrics (matches compare table columns). */
function labelMetric(base: string, source: 'markets' | 'onchain'): string {
  return `${base} (${source})`;
}

function renderPoolTable(facts: CitedFact[], asset: string): string[] {
  const lines: string[] = [];
  const indices = [
    ...new Set(
      facts
        .filter((f) => f.asset === asset && f.source === 'onchain_pool' && f.poolIndex != null)
        .map((f) => f.poolIndex!),
    ),
  ].sort((a, b) => a - b);
  if (!indices.length) return lines;
  lines.push(`| Pool | Reserves | 24h volume | 24h change |`);
  lines.push(`| --- | --- | --- | --- |`);
  for (const i of indices) {
    const reserves = factValue(facts, `${asset}.pool.${i}.reserves`);
    const volume = factValue(facts, `${asset}.pool.${i}.volume_24h_usd`);
    const change = factValue(facts, `${asset}.pool.${i}.change_24h_pct`);
    lines.push(
      `| ${i} | ${formatUsd(reserves)} | ${formatUsd(volume)} | ${formatPct(change)} |`,
    );
  }
  return lines;
}

function renderAssetSwapFacts(facts: CitedFact[], asset: string): string[] {
  const lines: string[] = [];
  const ticker = fact(facts, `${asset}.verdict`)?.ticker || facts.find((f) => f.asset === asset)?.ticker || asset.toUpperCase();
  const name = facts.find((f) => f.asset === asset && f.name)?.name;
  const heading = name ? `${name} (${ticker})` : ticker;
  lines.push(`### ${heading}`);

  const swap = fact(facts, 'plan.notional_usd') || fact(facts, `${asset}.notional_usd`);
  if (swap?.value != null) lines.push(`- Swap size: ${formatUsd(swap.value)}`);

  const verdict = fact(facts, `${asset}.verdict`);
  if (verdict) lines.push(`- ${verdict.display}`);

  const reserves = factValue(facts, `${asset}.onchain.reserves`) ?? factValue(facts, `${asset}.liquidity_usd`);
  if (reserves != null) lines.push(`- Onchain reserves: ${formatUsd(reserves)}`);

  const poolCount = factValue(facts, `${asset}.pool_count`);
  if (poolCount != null) lines.push(`- Pool count: ${poolCount}`);

  const volMarkets = factValue(facts, `${asset}.markets.volume_24h_usd`);
  const volOnchain = factValue(facts, `${asset}.onchain.volume_24h_usd`);
  if (volMarkets != null) lines.push(`- ${labelMetric('24h volume', 'markets')}: ${formatUsd(volMarkets)}`);
  if (volOnchain != null) lines.push(`- ${labelMetric('24h volume', 'onchain')}: ${formatUsd(volOnchain)}`);

  const change1h = fact(facts, `${asset}.onchain.change_1h_pct`);
  if (change1h && change1h.window === '1h') {
    lines.push(`- ${labelMetric('1h change', 'onchain')}: ${formatPct(change1h.value)}`);
  }

  const changeMarkets = factValue(facts, `${asset}.markets.change_24h_pct`);
  const changeOnchain = factValue(facts, `${asset}.onchain.change_24h_pct`);
  if (changeMarkets != null) {
    lines.push(`- ${labelMetric('24h change', 'markets')}: ${formatPct(changeMarkets)}`);
  }
  if (changeOnchain != null) {
    lines.push(`- ${labelMetric('24h change', 'onchain')}: ${formatPct(changeOnchain)}`);
  }

  const priceMarkets = factValue(facts, `${asset}.markets.price_usd`);
  const priceOnchain = factValue(facts, `${asset}.onchain.price_usd`);
  if (priceMarkets != null) lines.push(`- ${labelMetric('Price', 'markets')}: ${formatUsd(priceMarkets)}`);
  if (priceOnchain != null) lines.push(`- ${labelMetric('Price', 'onchain')}: ${formatUsd(priceOnchain)}`);

  const mcapMarkets = factValue(facts, `${asset}.markets.market_cap_usd`);
  const mcapOnchain = factValue(facts, `${asset}.onchain.market_cap_usd`);
  if (mcapMarkets != null) lines.push(`- ${labelMetric('Market cap', 'markets')}: ${formatUsd(mcapMarkets)}`);
  if (mcapOnchain != null) lines.push(`- ${labelMetric('Market cap', 'onchain')}: ${formatUsd(mcapOnchain)}`);

  lines.push(...renderPoolTable(facts, asset));
  return lines;
}

/** Deterministic Facts markdown from citedFacts. */
export function renderFactsBlock(
  bundle: CitedFactsBuild,
  intent: string,
  options: { question?: string } = {},
): string {
  const { facts } = bundle;
  const lines: string[] = ['### Facts'];

  const trending = facts.filter((f) => f.key.startsWith('trending.') && f.key.endsWith('.price_usd'));
  if (intent === 'trending' || (trending.length && !assetPrefixes(facts).length && intent !== 'tokenized_stocks')) {
    const ordered = [...trending].sort((a, b) => {
      const ra = factValue(facts, a.key.replace(/\.price_usd$/, '.rank')) ?? 0;
      const rb = factValue(facts, b.key.replace(/\.price_usd$/, '.rank')) ?? 0;
      return ra - rb;
    });
    for (const priceFact of ordered) {
      const id = priceFact.asset || '';
      const name = priceFact.name || fact(facts, `trending.${id}.name`)?.text || id;
      const ticker = priceFact.ticker || id.toUpperCase();
      const change = factValue(facts, `trending.${id}.change_24h_pct`);
      lines.push(`- ${name} (${ticker}): ${formatUsd(priceFact.value)}, 24h ${formatPct(change)}`);
    }
    return lines.join('\n');
  }

  const fetched = factValue(facts, 'stocks.fetched_count');
  if (intent === 'tokenized_stocks' || (fetched != null && intent !== 'compare' && intent !== 'preswap_risk')) {
    const catalog = factValue(facts, 'stocks.catalog_count');
    lines.push(
      `Tokenized stocks fetched: ${fetched ?? 0}${catalog != null ? ` of ${catalog} catalog entries` : ''}`,
    );
    const rows = facts.filter((f) => f.key.startsWith('stocks.') && f.key.endsWith('.price_usd'));
    for (const row of rows) {
      const name = row.name || fact(facts, `stocks.${row.asset}.name`)?.text || row.asset || 'asset';
      const ticker = row.ticker || String(row.asset || '').toUpperCase();
      lines.push(`- ${name} (${ticker}): ${formatUsd(row.value)}`);
    }
    return lines.join('\n');
  }

  let assets = assetPrefixes(facts);
  if (intent === 'compare' || assets.length >= 2) {
    assets = orderAssetsByQuestion(assets, bundle, options.question || '');
    lines.push(
      `| Asset | Price (markets) | Market cap (markets) | 24h volume (markets) | 24h change (markets) | 24h change (onchain) | Onchain reserves | Pools |`,
    );
    lines.push(`| --- | --- | --- | --- | --- | --- | --- | --- |`);
    for (const asset of assets) {
      const ticker = bundle.tickers.get(asset) || facts.find((f) => f.asset === asset)?.ticker || asset.toUpperCase();
      const name = bundle.names.get(asset) || facts.find((f) => f.asset === asset)?.name;
      const label = name ? `${name} (${ticker})` : ticker;
      const price = factValue(facts, `${asset}.markets.price_usd`) ?? factValue(facts, `${asset}.onchain.price_usd`);
      const mcap = factValue(facts, `${asset}.markets.market_cap_usd`) ?? factValue(facts, `${asset}.onchain.market_cap_usd`);
      const vol = factValue(facts, `${asset}.markets.volume_24h_usd`);
      const chM = factValue(facts, `${asset}.markets.change_24h_pct`);
      const chO = factValue(facts, `${asset}.onchain.change_24h_pct`);
      const reserves = factValue(facts, `${asset}.onchain.reserves`) ?? factValue(facts, `${asset}.liquidity_usd`);
      const pools = factValue(facts, `${asset}.pool_count`);
      lines.push(
        `| ${label} | ${formatUsd(price)} | ${formatUsd(mcap)} | ${formatUsd(vol)} | ${formatPct(chM)} | ${formatPct(chO)} | ${formatUsd(reserves)} | ${pools ?? 'n/a'} |`,
      );
    }
    for (const asset of assets) {
      const poolLines = renderPoolTable(facts, asset);
      if (poolLines.length) {
        const ticker = bundle.tickers.get(asset) || asset.toUpperCase();
        lines.push('');
        lines.push(`#### ${ticker} pools`);
        lines.push(...poolLines);
      }
    }
    return lines.join('\n');
  }

  if (assets.length === 1) {
    lines.push(...renderAssetSwapFacts(facts, assets[0]!));
    return lines.join('\n');
  }

  // Fallback: list displays.
  for (const f of facts) {
    if (f.kind === 'label') continue;
    lines.push(`- ${f.display}`);
  }
  return lines.join('\n');
}

/** Stable fingerprint of the facts block for order-independence tests. */
export function factsBlockFingerprint(
  bundle: CitedFactsBuild,
  intent: string,
  options: { question?: string } = {},
): string {
  return renderFactsBlock(bundle, intent, options);
}

/** @deprecated Slot substitution removed — kept as no-op bridge for old imports. */
export function validatePlaceholderAnswer(
  answer: string,
  _facts: CitedFact[],
  aliasesOrOptions?: Map<string, string> | { aliases?: Map<string, string>; entityNames?: string[] },
): ContextValidationResult {
  const options =
    aliasesOrOptions instanceof Map ? { entityNames: [] as string[] } : aliasesOrOptions ?? {};
  return validateContextParagraph(answer.replace(/\{\{[^}]+\}\}/g, ' '), {
    entityNames: options.entityNames,
  });
}

/** @deprecated */
export function renderPlaceholders(text: string, _facts: CitedFact[], _aliases?: Map<string, string>): string {
  return text;
}

/** @deprecated */
export function materializeSlotAnswer(
  answer: string,
  facts: CitedFact[],
  aliasesOrOptions?: Map<string, string> | { aliases?: Map<string, string>; entityNames?: string[] },
): { ok: true; text: string } | { ok: false; reason: string } {
  const options =
    aliasesOrOptions instanceof Map
      ? { entityNames: [] as string[] }
      : aliasesOrOptions ?? {};
  const checked = validateContextParagraph(answer.replace(/\{\{[^}]+\}\}/g, 'SLOT'), {
    entityNames: options.entityNames,
  });
  if (!checked.ok) return { ok: false, reason: checked.reason || 'invalid' };
  void facts;
  return { ok: true, text: answer };
}

/** @deprecated */
export function answerGroundedInCitedFacts(answer: string, facts: CitedFact[]): boolean {
  void facts;
  return validateContextParagraph(answer).ok;
}

/** @deprecated alias */
export const formatSelfLabeledDisplay = formatFactDisplay;
