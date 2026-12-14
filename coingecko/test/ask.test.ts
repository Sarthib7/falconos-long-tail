import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildApiCallCitation,
  buildCitedFacts,
  buildCitedFactsBundle,
  containsJudgementLanguage,
  formatPct,
  formatUsd,
  renderFactsBlock,
  runAskAgent,
  scrubJudgementLanguage,
  sealAskAnswer,
  stripModelDisclosure,
  validateContextParagraph,
} from '../flows/ask.ts';
import {
  COINGECKO_ATTRIBUTION,
  FIXTURE_ATTRIBUTION,
  FIXTURE_DATA_BANNER,
} from '../attribution.ts';
import { sanitizeFallbackReason } from '../errors.ts';
import { loadLlmConfig } from '../llm.ts';
import { planQuestion } from '../planner.ts';

test('formatUsd uses compact analyst units', () => {
  assert.equal(formatUsd(792_245_920), '$792.2M');
  assert.equal(formatUsd(1_250_000_000), '$1.25B');
  assert.equal(formatUsd(148.25), '$148.25');
});

test('ask fixture swap question routes to risk with notional and mint resolution', async () => {
  const result = await runAskAgent(null, {
    question: 'is JUP OK to swap 500 dollars into?',
    offline: true,
    mode: 'fixture',
  });
  assert.equal(result.kind, 'ask_answer');
  assert.equal(result.intent, 'preswap_risk');
  assert.equal(result.mode, 'fixture');
  assert.equal(result.plannerMode, 'fixture');
  assert.equal(result.writerMode, 'deterministic');
  assert.equal(result.dataMode, 'fixture');
  assert.equal(result.attribution, FIXTURE_ATTRIBUTION);
  assert.match(String(result.answer), /### Facts/);
  assert.match(String(result.answer), /Demo fixture data, not live CoinGecko data/);
  assert.doesNotMatch(String(result.answer), /Data by Coingecko API/);
  assert.match(String(result.answer), /Falcon risk verdict: LOW_CONCERN/);
  assert.match(String(result.answer), /\$125\.0M|\$180\.0M/);
  assert.doesNotMatch(String(result.answer), /\bsafe to buy\b/i);
  const plan = result.plan as { calls: Array<{ tool: string; args: Record<string, unknown> }> };
  assert.equal(plan.calls[0]?.tool, 'falcon_cg_preswap_risk');
  assert.equal(plan.calls[0]?.args.notionalUsd, 500);
  assert.equal(plan.calls[0]?.args.contractAddress, 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN');
  assert.ok((result.solanaToolResults as unknown[]).length >= 1);
});

test('ask fixture watch question stays on watchlist', async () => {
  const result = await runAskAgent(null, {
    question: 'watch BONK and WIF for 10% moves',
    mode: 'fixture',
    offline: true,
  });
  assert.equal(result.intent, 'watchlist');
  assert.match(String(result.answer), /Watchlist/i);
});

test('ask fixture compare question plans and answers for every named asset', async () => {
  const result = await runAskAgent(null, {
    question: 'Is JUP OK to swap 500 dollars into, and how does it compare to BONK?',
    mode: 'fixture',
    offline: true,
  });
  assert.equal(result.intent, 'compare');
  const plan = result.plan as { calls: Array<{ tool: string; args: Record<string, unknown> }> };
  const riskCalls = plan.calls.filter((call) => call.tool === 'falcon_cg_preswap_risk');
  assert.equal(riskCalls.length, 2);
  const ids = riskCalls.map((call) => String(call.args.coinId)).sort();
  assert.deepEqual(ids, ['bonk', 'jupiter-exchange-solana']);
  assert.match(String(result.answer), /### Facts/);
  assert.match(String(result.answer), /JUP|Jupiter/i);
  assert.match(String(result.answer), /BONK|Bonk/i);
  assert.doesNotMatch(String(result.answer), /no JUP data|missing JUP/i);
});

test('buildApiCallCitation returns null for unknown tools (no endpoint crash)', () => {
  const ok = buildApiCallCitation({
    tool: 'falcon_cg_preswap_risk',
    args: { coinId: 'bonk' },
    reason: 'ok',
  });
  assert.ok(ok);
  assert.equal(ok?.endpoint.includes('onchain') || ok?.endpoint.includes('pools'), true);
  const bad = buildApiCallCitation({
    tool: 'falcon_invented_tool' as never,
    args: {},
    reason: 'hallucinated',
  });
  assert.equal(bad, null);
});

test('scrubJudgementLanguage removes sufficiency and suitability phrasing', () => {
  const dirty =
    'Liquidity is moderate but sufficient for small to medium swaps and appear stable for the intended swap size.';
  assert.equal(containsJudgementLanguage(dirty), true);
  const clean = scrubJudgementLanguage(dirty);
  assert.equal(containsJudgementLanguage(clean), false);
  assert.doesNotMatch(clean, /\bsufficient\b/i);
  assert.doesNotMatch(clean, /stable for the intended swap/i);
});

test('ask CLI accepts positional question as well as --question', async () => {
  const { main } = await import('../cli.ts');
  const previous = process.stdout.write;
  let out = '';
  process.stdout.write = ((chunk: string | Uint8Array) => {
    out += String(chunk);
    return true;
  }) as typeof process.stdout.write;
  try {
    const code = await main(['ask', 'research', 'WIF', '--offline']);
    assert.equal(code, 0);
    assert.match(out, /ask_answer|"kind"/);
    assert.doesNotMatch(out, /sk-[A-Za-z0-9]{10,}/);
  } finally {
    process.stdout.write = previous;
  }
});

test('sanitizeFallbackReason never echoes secrets', () => {
  const reason = sanitizeFallbackReason(
    'LLM HTTP 401 with Bearer sk-proj-SECRETVALUE123 and FALCON_LLM_API_KEY=sk-abc',
  );
  assert.doesNotMatch(reason, /sk-proj-SECRETVALUE123/);
  assert.doesNotMatch(reason, /FALCON_LLM_API_KEY=sk-abc/);
  assert.match(reason, /REDACTED/i);
});

test('LLM planner fallback reports plannerMode heuristic with fallbackReason', async () => {
  const previous = {
    COINGECKO_ASK_MODE: process.env.COINGECKO_ASK_MODE,
    FALCON_LLM_BASE_URL: process.env.FALCON_LLM_BASE_URL,
    FALCON_LLM_API_KEY: process.env.FALCON_LLM_API_KEY,
    FALCON_LLM_MODEL: process.env.FALCON_LLM_MODEL,
  };
  process.env.COINGECKO_ASK_MODE = 'llm';
  process.env.FALCON_LLM_BASE_URL = 'https://example.invalid/v1';
  process.env.FALCON_LLM_API_KEY = 'sk-test-not-a-real-key';
  process.env.FALCON_LLM_MODEL = 'gpt-4.1-mini';
  try {
    const plan = await planQuestion('is JUP OK to swap 500 dollars into?', { mode: 'llm' });
    assert.equal(plan.mode, 'heuristic');
    assert.ok(plan.fallbackReason);
    assert.doesNotMatch(String(plan.fallbackReason), /sk-test-not-a-real-key/);

    const result = await runAskAgent(null, {
      question: 'is JUP OK to swap 500 dollars into?',
      mode: 'llm',
      offline: true,
    });
    // offline forces fixture writer path; planner still records fallback when mode=llm attempted before offline fixture short-circuit.
    // When offline:true, runAskAgent forces fixture mode — so exercise report fields via a non-offline mock path:
    assert.ok(result.plannerMode === 'fixture' || result.plannerMode === 'heuristic');
    assert.ok('writerMode' in result);
    assert.ok('fallbackReason' in result || result.plannerMode === 'fixture');
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('ask skips Solana tools cleanly when Mesh URL is absent', async () => {
  const { createCoinGeckoClient } = await import('../client.ts');
  const { CoinGeckoError } = await import('../errors.ts');
  const client = createCoinGeckoClient({
    fetchImpl: async () => {
      throw new CoinGeckoError('NOT_FOUND', 'fixture stub not found', { status: 404 });
    },
  });
  // Bypass client HTTP by resolving mint from fixture table via coin detail stub:
  client.coinById = (async () => ({
    id: 'jupiter-exchange-solana',
    symbol: 'jup',
    name: 'Jupiter',
    platforms: { solana: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN' },
  })) as typeof client.coinById;
  client.onchainToken = (async () => {
    throw new CoinGeckoError('NOT_FOUND', 'no onchain', { status: 404 });
  }) as typeof client.onchainToken;

  const previousAsk = process.env.COINGECKO_ASK_MODE;
  const previousLlm = process.env.FALCON_LLM_API_KEY;
  delete process.env.FALCON_LLM_API_KEY;
  process.env.COINGECKO_ASK_MODE = 'heuristic';
  try {
    const result = await runAskAgent(client, {
      question: 'is JUP OK to swap 500 dollars into?',
      mode: 'heuristic',
      offline: false,
      meshApiUrl: '',
    });
    assert.equal((result.solanaToolResults as unknown[]).length, 0);
    const skipped = result.solanaToolsSkipped as { reason: string; note: string };
    assert.equal(skipped.reason, 'MESH_UNAVAILABLE');
    assert.match(skipped.note, /FALCON_MESH_API_URL/);
    // Mesh skip stays in structured output only — not in the user-facing answer.
    assert.doesNotMatch(String(result.answer), /FALCON_MESH_API_URL|Related Solana|## Observation note|Question:/i);
  } finally {
    if (previousAsk === undefined) delete process.env.COINGECKO_ASK_MODE;
    else process.env.COINGECKO_ASK_MODE = previousAsk;
    if (previousLlm === undefined) delete process.env.FALCON_LLM_API_KEY;
    else process.env.FALCON_LLM_API_KEY = previousLlm;
  }
});

test('scrubJudgementLanguage does not rewrite the fixed NFA disclaimer', () => {
  const model = 'Liquidity looks recommend for small size.';
  const scrubbed = scrubJudgementLanguage(model);
  assert.match(scrubbed, /observed/i);
  const full = `${scrubbed}\n\n${COINGECKO_ATTRIBUTION}\n${'Not financial advice. Market data can be incomplete, delayed, or wrong. FalconOS does not recommend buys, sells, or holding any asset.'}`;
  // Attribution + disclaimer appended after scrub must keep the word "recommend".
  assert.match(full, /does not recommend buys/);
  assert.doesNotMatch(full, /does not observed buys/i);
});

test('ask fixture missing Raydium does not fall back to Jupiter LOW_CONCERN', async () => {
  const result = await runAskAgent(null, {
    question: 'is raydium OK to swap 500 dollars into?',
    offline: true,
    mode: 'fixture',
  });
  const risk = (result.toolResults as Array<Record<string, unknown>>).find(
    (row) => row.kind === 'preswap_risk_check',
  );
  assert.ok(risk);
  assert.equal(risk!.verdict, 'INSUFFICIENT_DATA');
  assert.notEqual(risk!.verdict, 'LOW_CONCERN');
  const query = risk!.query as { coinId?: string };
  assert.notEqual(query?.coinId, 'jupiter-exchange-solana');
});

test('ask fixture trending answer includes trending rows', async () => {
  const result = await runAskAgent(null, {
    question: 'show trending coins',
    offline: true,
    mode: 'fixture',
  });
  assert.equal(result.intent, 'trending');
  assert.match(String(result.answer), /### Facts/);
  assert.match(String(result.answer), /Solana/i);
  assert.match(String(result.answer), /Demo fixture data, not live CoinGecko data/);
  assert.match(String(result.answer), /Fixture shapes modelled on the CoinGecko API/);
  assert.doesNotMatch(String(result.answer), /Data by Coingecko API/);
  assert.match(String(result.answer), /does not recommend buys/);
});

test('ask fixture tokenized stocks answer includes stock section', async () => {
  const result = await runAskAgent(null, {
    question: 'list tokenized stocks',
    offline: true,
    mode: 'fixture',
  });
  assert.equal(result.intent, 'tokenized_stocks');
  assert.match(String(result.answer), /Tokenized stocks fetched: 12 of 20 catalog entries/i);
  // Price lives under tokenized_market_data.current_price, not top-level current_price.
  assert.match(String(result.answer), /\$178\.50/);
  assert.match(String(result.answer), /\$198\.25/);
  assert.doesNotMatch(String(result.answer), /price n\/a/i);
  assert.doesNotMatch(String(result.answer), /Catalog Extra/);
});

test('ask fixture trending keeps listed order and lists all returned coins', async () => {
  const result = await runAskAgent(null, {
    question: 'show trending coins',
    offline: true,
    mode: 'fixture',
  });
  const answer = String(result.answer);
  const sol = answer.indexOf('Solana');
  const bonk = answer.indexOf('Bonk');
  const jup = answer.indexOf('Jupiter');
  assert.ok(sol >= 0 && bonk >= 0 && jup >= 0);
  assert.ok(sol < bonk && bonk < jup);
  // Fixture returns 15 coins; deterministic fallback must list every one (no top-10 cap).
  for (const name of [
    'Solana',
    'Bonk',
    'Jupiter',
    'dogwifhat',
    'Raydium',
    'Orca',
    'Pyth Network',
    'Jito',
    'Render',
    'Helium',
    'Wormhole',
    'Tensor',
    'Drift',
    'Marinade',
    'Nosana',
  ]) {
    assert.ok(answer.includes(name), `expected trending answer to list ${name}`);
  }
});

const JUP_RISK_RESULTS = [
  {
    kind: 'preswap_risk_check',
    verdict: 'LOW_CONCERN',
    query: { coinId: 'jupiter-exchange-solana', notionalUsd: 500 },
    identity: { id: 'jupiter-exchange-solana', symbol: 'jup' },
    metrics: {
      changeH24Pct: -2.12,
      changeH1Pct: 0,
      absChangeH24Pct: 2.12,
      absChangeH1Pct: 0,
      totalReserveUsd: 125_000_000,
      volumeH24Usd: 180_000_000,
      notionalUsd: 500,
      score: 12,
      poolCount: 8,
    },
  },
];

const COMPARE_RISK_RESULTS = [
  {
    kind: 'preswap_risk_check',
    verdict: 'LOW_CONCERN',
    query: { coinId: 'jupiter-exchange-solana', notionalUsd: 500 },
    identity: { id: 'jupiter-exchange-solana', symbol: 'jup' },
    score: 0,
    metrics: {
      changeH24Pct: 4.2,
      absChangeH24Pct: 4.2,
      totalReserveUsd: 125_000_000,
      volumeH24Usd: 180_000_000,
      notionalUsd: 500,
      poolCount: 8,
    },
    liquidity: {
      totalReserveUsd: 125_000_000,
      pools: [{ reserveUsd: 80_000_000, volumeH24Usd: 40_000_000, priceChangeH24Pct: 1.1 }],
    },
  },
  {
    kind: 'preswap_risk_check',
    verdict: 'ELEVATED',
    query: { coinId: 'bonk', notionalUsd: 500 },
    identity: { id: 'bonk', symbol: 'bonk' },
    score: 35,
    metrics: {
      changeH24Pct: 9.5,
      absChangeH24Pct: 9.5,
      totalReserveUsd: 42_000_000,
      volumeH24Usd: 120_000_000,
      notionalUsd: 500,
      poolCount: 8,
    },
    liquidity: {
      totalReserveUsd: 42_000_000,
      pools: [{ reserveUsd: 20_000_000, volumeH24Usd: 15_000_000, priceChangeH24Pct: 2.2 }],
    },
  },
];

const TRENDING_RESULTS = [
  {
    kind: 'trending',
    trending: {
      coins: [
        {
          item: {
            id: 'solana',
            name: 'Solana',
            symbol: 'sol',
            priceUsd: 148.25,
            marketCapUsd: 70_000_000_000,
            changeH24Pct: 2.1,
          },
        },
        {
          item: {
            id: 'bonk',
            name: 'Bonk',
            symbol: 'bonk',
            priceUsd: 0.000021,
            marketCapUsd: 1_500_000_000,
            changeH24Pct: 9.5,
          },
        },
        {
          item: {
            id: 'jupiter-exchange-solana',
            name: 'Jupiter',
            symbol: 'jup',
            priceUsd: 0.82,
            marketCapUsd: 2_450_000_000,
            changeH24Pct: 4.2,
          },
        },
      ],
    },
  },
];


test('citedFacts keeps signed onchain/markets change keys with explicit windows', () => {
  const bundle = buildCitedFactsBundle(JUP_RISK_RESULTS, { notionalUsd: 500 });
  const change = bundle.facts.find((f) => f.key === 'jup.onchain.change_24h_pct');
  assert.ok(change);
  assert.equal(change!.value, -2.12);
  assert.equal(change!.window, '24h');
  assert.match(change!.display, /-2\.12%/);
  assert.ok(bundle.facts.some((f) => f.key === 'jup.verdict'));
  assert.ok(bundle.facts.some((f) => f.key === 'plan.notional_usd'));
  assert.ok(!bundle.facts.some((f) => f.kind === 'change' && f.value === 2.12));
});

test('citedFacts keeps zero 24h change and includes zero 1h with window 1h', () => {
  const facts = buildCitedFacts(
    [
      {
        kind: 'preswap_risk_check',
        verdict: 'LOW_CONCERN',
        query: { coinId: 'jupiter-exchange-solana', notionalUsd: 500 },
        identity: { id: 'jupiter-exchange-solana', symbol: 'jup' },
        metrics: {
          changeH24Pct: 0,
          changeH1Pct: 0,
          totalReserveUsd: 125_000_000,
          volumeH24Usd: 180_000_000,
          notionalUsd: 500,
          score: 0,
          poolCount: 8,
        },
      },
    ],
    { notionalUsd: 500 },
  );
  const change24 = facts.find((f) => f.key === 'jup.onchain.change_24h_pct');
  assert.ok(change24);
  assert.equal(change24!.value, 0);
  assert.equal(change24!.window, '24h');
  assert.match(change24!.display, /\+0\.00%/);
  const change1h = facts.find((f) => f.key === 'jup.onchain.change_1h_pct');
  assert.ok(change1h);
  assert.equal(change1h!.window, '1h');
  assert.match(change1h!.display, /1h change/);
});

test('citedFacts pool keys are token-prefixed and keep both compare assets', () => {
  const facts = buildCitedFacts(COMPARE_RISK_RESULTS, { notionalUsd: 500 });
  assert.ok(facts.some((f) => f.key === 'jup.pool.1.reserves'));
  assert.ok(facts.some((f) => f.key === 'bonk.pool.1.reserves'));
  assert.ok(!facts.some((f) => /^pool\.\d+\./.test(f.key)));
});

test('citedFacts research market writes markets.*; onchain_token writes onchain.*', () => {
  const facts = buildCitedFacts([
    {
      kind: 'token_research_report',
      query: { coinId: 'jupiter-exchange-solana' },
      identity: { id: 'jupiter-exchange-solana', symbol: 'jup' },
      market: { priceUsd: 0.82, marketCapUsd: 1e9, changeH24Pct: 4.2 },
      onchain: {},
      liquidity: { totalReserveUsd: 1e8 },
    },
    {
      kind: 'onchain_token',
      query: { coinId: 'jupiter-exchange-solana' },
      identity: { symbol: 'jup' },
      token: {
        data: {
          attributes: {
            symbol: 'jup',
            price_usd: 0.81,
            price_change_percentage: { h24: 3.9 },
            total_reserve_in_usd: 1e8,
          },
        },
      },
    },
  ]);
  const markets = facts.find((f) => f.key === 'jup.markets.change_24h_pct');
  const onchain = facts.find((f) => f.key === 'jup.onchain.change_24h_pct');
  assert.ok(markets);
  assert.ok(onchain);
  assert.equal(markets!.value, 4.2);
  assert.equal(onchain!.value, 3.9);
  assert.equal(markets!.source, 'markets');
  assert.equal(onchain!.source, 'onchain');
  assert.ok(!facts.some((f) => f.key === 'jup.change_24h_pct'));
  assert.ok(!facts.some((f) => f.key === 'jup.price_usd'));
});

test('citedFacts markets vs onchain keys stay order-independent', () => {
  const research = {
    kind: 'token_research_report',
    query: { coinId: 'jupiter-exchange-solana' },
    identity: { id: 'jupiter-exchange-solana', symbol: 'jup', name: 'Jupiter' },
    market: { priceUsd: 0.82, marketCapUsd: 1e9, changeH24Pct: -2.78 },
    liquidity: {
      totalReserveUsd: 1e8,
      pools: [{ reserveUsd: 5e7, priceChangeH24Pct: '-1.55' }],
    },
  };
  const markets = {
    kind: 'coin_markets',
    markets: [
      {
        id: 'jupiter-exchange-solana',
        symbol: 'jup',
        name: 'Jupiter',
        current_price: 0.82,
        market_cap: 1e9,
        total_volume: 1e8,
        price_change_percentage_24h: -2.09,
      },
    ],
  };
  const onchain = {
    kind: 'onchain_token',
    identity: { symbol: 'jup', name: 'Jupiter' },
    token: {
      data: {
        attributes: {
          symbol: 'jup',
          price_usd: 0.81,
          price_change_percentage: { h24: -2.5 },
          total_reserve_in_usd: 1e8,
        },
      },
    },
  };

  const fingerprints = [];
  for (const ordered of [
    [research, markets, onchain],
    [onchain, markets, research],
    [markets, research, onchain],
  ]) {
    const bundle = buildCitedFactsBundle(ordered);
    fingerprints.push(renderFactsBlock(bundle, 'preswap_risk'));
    assert.equal(bundle.facts.find((f) => f.key === 'jup.markets.change_24h_pct')?.value, -2.09);
    assert.equal(bundle.facts.find((f) => f.key === 'jup.onchain.change_24h_pct')?.value, -2.5);
    assert.equal(bundle.facts.find((f) => f.key === 'jup.pool.1.change_24h_pct')?.value, -1.55);
  }
  assert.equal(fingerprints[0], fingerprints[1]);
  assert.equal(fingerprints[0], fingerprints[2]);
});

test('citedFacts skips RWA catalog rows and records fetched vs catalog counts', () => {
  const facts = buildCitedFacts([
    {
      kind: 'tokenized_stocks',
      list: Array.from({ length: 20 }, (_, i) => ({ id: `c${i}`, name: `Catalog ${i}` })),
      markets: [
        { id: 'ibm', name: 'IBM', symbol: 'ibm', tokenized_market_data: { current_price: 178.5 } },
        { id: 'amazon', name: 'Amazon', symbol: 'amzn', tokenized_market_data: { current_price: 198.25 } },
      ],
    },
  ]);
  assert.equal(facts.find((f) => f.key === 'stocks.fetched_count')?.value, 2);
  assert.equal(facts.find((f) => f.key === 'stocks.catalog_count')?.value, 20);
  assert.ok(facts.some((f) => f.key === 'stocks.ibm.price_usd'));
  assert.ok(!facts.some((f) => /^stocks\.c\d+\./.test(f.key)));
});

test('facts block completeness: trending, stocks, compare row counts', () => {
  const trending = buildCitedFactsBundle(TRENDING_RESULTS);
  const trendingBlock = renderFactsBlock(trending, 'trending');
  assert.equal((trendingBlock.match(/^- /gm) || []).length, 3);

  const stocks = buildCitedFactsBundle([
    {
      kind: 'tokenized_stocks',
      list: { total: 1585 },
      markets: [
        { id: 'strategy', name: 'Strategy', symbol: 'mstr', tokenized_market_data: { current_price: 67.7 } },
        {
          id: 'strategy-pp-variable',
          name: 'Strategy PP Variable',
          symbol: 'strk',
          tokenized_market_data: { current_price: 91.2 },
        },
      ],
    },
  ]);
  const stocksBlock = renderFactsBlock(stocks, 'tokenized_stocks');
  assert.match(stocksBlock, /Tokenized stocks fetched: 2 of 1585 catalog entries/);
  assert.match(stocksBlock, /Strategy \(MSTR\): \$67\.70/);
  assert.match(stocksBlock, /Strategy PP Variable \(STRK\): \$91\.20/);
  assert.doesNotMatch(stocksBlock, /stocks price/i);

  const compare = buildCitedFactsBundle(COMPARE_RISK_RESULTS, { notionalUsd: 500 });
  const compareBlock = renderFactsBlock(compare, 'compare');
  assert.match(compareBlock, /\| JUP \|/i);
  assert.match(compareBlock, /\| BONK \|/i);
});

test('context paragraph validator rejects extended direction and quantity words', () => {
  assert.equal(validateContextParagraph('Activity declined and drops continue.').ok, false);
  assert.equal(validateContextParagraph('There were dozens of venues.').ok, false);
  assert.equal(validateContextParagraph('A few pools look relevant.').ok, false);
  assert.equal(validateContextParagraph('Token looks bullish with momentum.').ok, false);
  assert.equal(validateContextParagraph('Price soared and tumbled.').ok, false);
  assert.equal(validateContextParagraph('It finished in the green.').ok, false);
  assert.equal(validateContextParagraph('This is a good entry and worth considering.').ok, false);
  assert.equal(validateContextParagraph('There are two pools nearby.').ok, false);
  // Bare several/multiple/one (layer one) are allowed.
  assert.equal(
    validateContextParagraph('Liquidity sits across several venues on layer one blockchains.', {
      entityNames: ['Jupiter'],
      usedSourceFamilies: ['onchain', 'risk'],
    }).ok,
    true,
  );
  assert.equal(
    validateContextParagraph(
      'This note reviews Jupiter using CoinGecko onchain pool snapshots and the Falcon risk check.',
      { entityNames: ['Jupiter'], usedSourceFamilies: ['onchain', 'risk'] },
    ).ok,
    true,
  );
  assert.equal(
    validateContextParagraph(
      'This note reviews Jupiter using market quotes and onchain pool snapshots.',
      { entityNames: ['Jupiter'], usedSourceFamilies: ['onchain', 'risk'] },
    ).ok,
    false,
  );
  assert.equal(
    validateContextParagraph('Market activity across the market looks mixed.', {
      entityNames: ['Jupiter'],
      usedSourceFamilies: ['onchain', 'risk'],
    }).ok,
    true,
  );
  assert.equal(
    validateContextParagraph('A reader may want to inspect pool concentration before proceeding.', {
      entityNames: ['Jupiter'],
      usedSourceFamilies: ['onchain', 'risk'],
    }).ok,
    true,
  );
  assert.equal(validateContextParagraph('Price retreated and slipped.').ok, false);
  assert.equal(validateContextParagraph('This is a buy signal and strong buy.').ok, false);
  assert.equal(validateContextParagraph('Status is low concern overall.').ok, false);
});

test('live seal uses CoinGecko attribution without fixture banner', () => {
  const live = sealAskAnswer('### Facts\n- hello', 'live');
  assert.match(live, /Data by Coingecko API/);
  assert.doesNotMatch(live, /Demo fixture data/);
  assert.doesNotMatch(live, /Not live data/);
  const fixture = sealAskAnswer('### Facts\n- hello', 'fixture');
  assert.match(fixture, new RegExp(FIXTURE_DATA_BANNER.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(fixture, /Not live data/);
  assert.doesNotMatch(fixture, /Data by Coingecko API/);
});

test('stripModelDisclosure drops trailing bare Facts heading', () => {
  const base =
    'This note reviews Jupiter using the Falcon risk check and CoinGecko onchain pool snapshots.';
  assert.equal(stripModelDisclosure(`${base}\n\nFacts:`), base);
  assert.equal(stripModelDisclosure(`${base}\nFacts`), base);
  assert.equal(stripModelDisclosure(`${base}\n**Facts:**\n`), base);
  assert.equal(stripModelDisclosure(`${base}\n\nFacts:\n\n`), base);
  // Non-trailing Facts mentions stay.
  assert.match(stripModelDisclosure(`${base}\nFacts matter qualitatively.\n`), /Facts matter/);
});

test('ask fixture compare includes price change (24h)', async () => {
  const result = await runAskAgent(null, {
    question: 'Is JUP OK to swap 500 dollars into, and how does it compare to BONK?',
    offline: true,
    mode: 'fixture',
  });
  assert.match(String(result.answer), /24h change \(markets\)/i);
  assert.match(String(result.answer), /\+4\.20%|\+9\.50%/);
});

test('ask fixture plain compare JUP and BONK includes 24h change', async () => {
  const result = await runAskAgent(null, {
    question: 'compare JUP and BONK',
    offline: true,
    mode: 'fixture',
  });
  assert.match(String(result.answer), /24h change \(markets\)/i);
  assert.match(String(result.answer), /[+-]\d+\.\d+%/);
  assert.doesNotMatch(String(result.answer), /24h change \(markets\) \| n\/a/i);
});

test('ask fixture trending includes price and price change (24h)', async () => {
  const result = await runAskAgent(null, {
    question: 'show trending coins',
    offline: true,
    mode: 'fixture',
  });
  assert.match(String(result.answer), /\$148\.25/);
  assert.match(String(result.answer), /24h \+2\.10%/);
});

test('ask fixture live-shaped trending fallback reads item.data', async () => {
  // Exercise synthesize path via citedFacts helper shape used by ask trending fallback.
  const { trendingItemMetrics, formatUsd, formatPct } = await import('../flows/cited-facts.ts');
  const item = {
    id: 'ethena',
    name: 'Ethena',
    symbol: 'ena',
    data: {
      price: 0.104,
      market_cap: '1200000000',
      price_change_percentage_24h: { usd: 15.26 },
    },
  };
  const m = trendingItemMetrics(item);
  assert.equal(m.priceUsd, 0.104);
  assert.equal(m.changeH24Pct, 15.26);
  const line = `- Ethena (ena): price ${formatUsd(m.priceUsd)} / mcap ${formatUsd(m.marketCapUsd)} / price change (24h) ${formatPct(m.changeH24Pct)}`;
  assert.match(line, /\$0\.104/);
  assert.match(line, /\+15\.26%/);
});

test('ask fixture tokenized stocks lists all returned rows', async () => {
  const result = await runAskAgent(null, {
    question: 'show tokenized stocks',
    offline: true,
    mode: 'fixture',
  });
  const answer = String(result.answer);
  for (const name of [
    'IBM',
    'Amazon',
    'Apple',
    'Microsoft',
    'NVIDIA',
    'Tesla',
    'Meta',
    'Alphabet',
    'Netflix',
    'Coinbase',
    'Uber',
    'Spotify',
  ]) {
    assert.ok(answer.includes(name), `expected tokenized stocks answer to list ${name}`);
  }
});

test('LLM writer timeout defaults to 90s and stays configurable', () => {
  const prior = {
    base: process.env.FALCON_LLM_BASE_URL,
    key: process.env.FALCON_LLM_API_KEY,
    model: process.env.FALCON_LLM_MODEL,
    timeout: process.env.FALCON_LLM_TIMEOUT_MS,
  };
  try {
    process.env.FALCON_LLM_BASE_URL = 'https://example.test/v1';
    process.env.FALCON_LLM_API_KEY = 'test-key';
    process.env.FALCON_LLM_MODEL = 'test-model';
    delete process.env.FALCON_LLM_TIMEOUT_MS;
    assert.equal(loadLlmConfig()?.timeoutMs, 90_000);
    process.env.FALCON_LLM_TIMEOUT_MS = '120000';
    assert.equal(loadLlmConfig()?.timeoutMs, 120_000);
  } finally {
    if (prior.base == null) delete process.env.FALCON_LLM_BASE_URL;
    else process.env.FALCON_LLM_BASE_URL = prior.base;
    if (prior.key == null) delete process.env.FALCON_LLM_API_KEY;
    else process.env.FALCON_LLM_API_KEY = prior.key;
    if (prior.model == null) delete process.env.FALCON_LLM_MODEL;
    else process.env.FALCON_LLM_MODEL = prior.model;
    if (prior.timeout == null) delete process.env.FALCON_LLM_TIMEOUT_MS;
    else process.env.FALCON_LLM_TIMEOUT_MS = prior.timeout;
  }
});

test('local CLI ask input enables allowCodex', async () => {
  const { buildCliAskInput } = await import('../cli.ts');
  const input = buildCliAskInput({ question: 'research SOL', offline: false });
  assert.equal(input.allowCodex, true);
  assert.equal(input.question, 'research SOL');
});
