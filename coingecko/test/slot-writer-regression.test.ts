/**
 * Round-10 polish regressions: context false-drops, sources, advice, demo noise, compare order.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildCitedFactsBundle,
  factsBlockFingerprint,
  orderAssetsByQuestion,
  renderFactsBlock,
  validateContextParagraph,
} from '../flows/cited-facts.ts';
import { scrubJudgementLanguage, runAskAgent } from '../flows/ask.ts';
import { parseToolInput } from '../tools.ts';

const JUP_RESULTS = [
  {
    kind: 'preswap_risk_check',
    verdict: 'LOW_CONCERN',
    query: { coinId: 'jupiter-exchange-solana', notionalUsd: 500 },
    identity: { id: 'jupiter-exchange-solana', symbol: 'jup', name: 'Jupiter', priceUsd: 0.82 },
    score: 0,
    metrics: {
      changeH24Pct: -2.12,
      changeH1Pct: 2.84,
      totalReserveUsd: 3_280_000,
      volumeH24Usd: 1_800_000,
      notionalUsd: 500,
      score: 0,
      poolCount: 3,
    },
    liquidity: {
      totalReserveUsd: 3_280_000,
      poolCount: 3,
      pools: [
        { reserveUsd: 2_000_000, volumeH24Usd: 900_000, priceChangeH24Pct: '-2.48' },
        { reserveUsd: 800_000, volumeH24Usd: 500_000, priceChangeH24Pct: -1.1 },
        { reserveUsd: 480_000, volumeH24Usd: 400_000, priceChangeH24Pct: 0.2 },
      ],
    },
  },
  {
    kind: 'coin_markets',
    markets: [
      {
        id: 'jupiter-exchange-solana',
        symbol: 'jup',
        name: 'Jupiter',
        current_price: 0.82,
        market_cap: 2.45e9,
        total_volume: 1.8e8,
        price_change_percentage_24h: -2.09,
      },
    ],
  },
  {
    kind: 'onchain_token',
    query: { contractAddress: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN' },
    identity: { symbol: 'jup', name: 'Jupiter' },
    token: {
      data: {
        attributes: {
          symbol: 'jup',
          name: 'Jupiter',
          price_usd: 0.81,
          market_cap_usd: 2.4e9,
          price_change_percentage: { h24: -2.5, h1: 2.84 },
          total_reserve_in_usd: 3_280_000,
          volume_usd: { h24: 1_800_000 },
        },
      },
      included: [],
    },
  },
];

test('facts block: JUP swap completeness, 1h window, dual 24h sources, onchain labels', () => {
  const bundle = buildCitedFactsBundle(JUP_RESULTS, { notionalUsd: 500 });
  const change1h = bundle.facts.find((f) => f.key === 'jup.onchain.change_1h_pct');
  assert.ok(change1h);
  assert.equal(change1h!.window, '1h');

  const onchainOnly = buildCitedFactsBundle([JUP_RESULTS[0]!, JUP_RESULTS[2]!], { notionalUsd: 500 });
  const block = renderFactsBlock(onchainOnly, 'preswap_risk');
  assert.match(block, /Price \(onchain\):/);
  assert.match(block, /Market cap \(onchain\):/);
  assert.match(block, /24h volume \(onchain\):/);
  assert.match(block, /1h change \(onchain\):/);
  assert.match(block, /\| Pool \| Reserves \| 24h volume \| 24h change \|/);
  assert.match(block, /\| --- \| --- \| --- \| --- \|/);
  assert.doesNotMatch(block, /^Pools:$/m);
});

test('facts block order-independent across tool result permutations', () => {
  const perms = [
    JUP_RESULTS,
    [JUP_RESULTS[1]!, JUP_RESULTS[2]!, JUP_RESULTS[0]!],
    [JUP_RESULTS[2]!, JUP_RESULTS[0]!, JUP_RESULTS[1]!],
  ];
  const fingerprints = perms.map((rows) =>
    factsBlockFingerprint(buildCitedFactsBundle(rows, { notionalUsd: 500 }), 'preswap_risk'),
  );
  for (const fp of fingerprints) assert.equal(fp, fingerprints[0]);
});

test('compare row order follows the question, not tool insertion order', () => {
  const compareResults = [
    {
      kind: 'preswap_risk_check',
      verdict: 'ELEVATED',
      query: { coinId: 'bonk', notionalUsd: 500 },
      identity: { id: 'bonk', symbol: 'bonk', name: 'Bonk' },
      metrics: { totalReserveUsd: 1e6, volumeH24Usd: 1e5, poolCount: 1, changeH24Pct: 1 },
    },
    {
      kind: 'preswap_risk_check',
      verdict: 'LOW_CONCERN',
      query: { coinId: 'jupiter-exchange-solana', notionalUsd: 500 },
      identity: { id: 'jupiter-exchange-solana', symbol: 'jup', name: 'Jupiter' },
      metrics: { totalReserveUsd: 2e6, volumeH24Usd: 2e5, poolCount: 1, changeH24Pct: 2 },
    },
    {
      kind: 'coin_markets',
      markets: [
        {
          id: 'bonk',
          symbol: 'bonk',
          name: 'Bonk',
          current_price: 0.00002,
          market_cap: 1e9,
          total_volume: 1e7,
          price_change_percentage_24h: 1,
        },
        {
          id: 'jupiter-exchange-solana',
          symbol: 'jup',
          name: 'Jupiter',
          current_price: 0.8,
          market_cap: 2e9,
          total_volume: 2e7,
          price_change_percentage_24h: 2,
        },
      ],
    },
  ];
  const bundle = buildCitedFactsBundle(compareResults, { notionalUsd: 500 });
  const ordered = orderAssetsByQuestion(['bonk', 'jup'], bundle, 'compare JUP and BONK');
  assert.deepEqual(ordered, ['jup', 'bonk']);
  const block = renderFactsBlock(bundle, 'compare', { question: 'compare JUP and BONK' });
  const jupIdx = block.indexOf('Jupiter (JUP)');
  const bonkIdx = block.indexOf('Bonk (BONK)');
  assert.ok(jupIdx >= 0 && bonkIdx >= 0 && jupIdx < bonkIdx);
});

test('context false-drop words accepted; unsourced and advice rejected', () => {
  const entities = ['Jupiter', 'JUP', '1inch'];
  const onchainRisk = { entityNames: entities, usedSourceFamilies: ['onchain', 'risk'] as const };
  const trending = { entityNames: entities, usedSourceFamilies: ['trending'] as const };
  const stocks = { entityNames: entities, usedSourceFamilies: ['stocks'] as const };

  assert.equal(
    validateContextParagraph('Liquidity sits across several venues on layer one blockchains.', onchainRisk)
      .ok,
    true,
    'several + layer one',
  );
  assert.equal(
    validateContextParagraph('Multiple venues quote the token on Solana.', onchainRisk).ok,
    true,
    'multiple',
  );
  assert.equal(validateContextParagraph('There are two pools nearby.', onchainRisk).ok, false, 'two pools');
  assert.equal(
    validateContextParagraph('This note uses market quotes for Jupiter.', onchainRisk).ok,
    false,
    'unsourced markets',
  );
  assert.equal(
    validateContextParagraph('Trending reflects social buzz and social media.', trending).ok,
    false,
    'unsourced social',
  );
  assert.equal(
    validateContextParagraph('Based on social interest.', trending).ok,
    false,
    'bare social',
  );
  assert.equal(
    validateContextParagraph('Social chatter is high.', trending).ok,
    false,
    'Social chatter',
  );
  assert.equal(
    validateContextParagraph('Overall sentiment looks mixed on the list.', trending).ok,
    true,
    'bare sentiment allowed',
  );
  assert.equal(
    validateContextParagraph('Market sentiment looks mixed on the list.', trending).ok,
    true,
    'market sentiment allowed',
  );
  assert.equal(
    validateContextParagraph('Tokenized stock pools dominate the list.', stocks).ok,
    false,
    'unsourced pools on stocks',
  );
  assert.equal(validateContextParagraph('The token looks bullish.', onchainRisk).ok, false, 'bullish');
  assert.equal(validateContextParagraph('It finished in the red.', onchainRisk).ok, false, 'in the red');
  assert.equal(
    validateContextParagraph('This is an attractive opportunity and a good entry.', onchainRisk).ok,
    false,
    'advice',
  );
  // "before proceeding" / "proceed with" are no longer treated as advice (false-drop fix).
  assert.equal(
    validateContextParagraph('A reader may want to inspect concentration before proceeding.', onchainRisk)
      .ok,
    true,
    'before proceeding allowed',
  );
  assert.equal(
    validateContextParagraph('Market activity across the market looks mixed.', onchainRisk).ok,
    true,
    'bare market allowed',
  );
  assert.equal(
    validateContextParagraph('Price retreated and slipped overnight.', onchainRisk).ok,
    false,
    'retreated/slipped',
  );
  assert.equal(
    validateContextParagraph('This looks like a buy signal and a strong buy.', onchainRisk).ok,
    false,
    'buy signal / strong buy',
  );
  assert.equal(
    validateContextParagraph('A careful review is advisable before any decision.', onchainRisk).ok,
    true,
    'advisable allowed',
  );
  assert.equal(
    validateContextParagraph('Status is low concern overall.', onchainRisk).ok,
    false,
    'spaced lowercase verdict',
  );
});

test('scrub-would-change drops context rather than rewriting', () => {
  const dirty = 'JUP is suitable for a swap and looks recommend.';
  const scrubbed = scrubJudgementLanguage(dirty);
  assert.notEqual(scrubbed, dirty);
  // Writer path drops the paragraph when scrub would change (see maybeLlmAnswer).
  assert.equal(scrubbed === dirty, false);
  assert.match(scrubbed, /observed|observation only/i);
  // Clean qualitative prose is unchanged by scrub.
  const clean = 'This note reviews Jupiter using the Falcon risk check and CoinGecko onchain pool snapshots.';
  assert.equal(scrubJudgementLanguage(clean), clean);
});

test('demo/fixture answer has no judge-facing noise strings', async () => {
  for (const question of [
    'is JUP OK to swap 500 dollars into?',
    'compare JUP and BONK',
    'show trending coins',
    'show tokenized stocks',
  ]) {
    const result = await runAskAgent(null, { question, offline: true, mode: 'fixture' });
    const answer = String(result.answer);
    assert.doesNotMatch(answer, /## Observation note/);
    assert.doesNotMatch(answer, /^Question:/m);
    assert.doesNotMatch(answer, /^Intent:/m);
    assert.doesNotMatch(answer, /Related Solana read-only tools/);
    assert.doesNotMatch(answer, /FALCON_MESH_API_URL/);
    assert.doesNotMatch(answer, /Note: Mint\(s\)/);
    assert.doesNotMatch(answer, /Note: Resolved coin id/);
    assert.match(answer, /### Facts/);
    assert.match(answer, /Demo fixture data, not live CoinGecko data/);
    assert.match(answer, /Fixture shapes modelled on the CoinGecko API\. Not live data\./);
    assert.doesNotMatch(answer, /Data by Coingecko API/);
    assert.equal(result.dataMode, 'fixture');
  }
});

test('demo JUP fixture includes a real pool table', async () => {
  for (const question of ['is JUP OK to swap 500 dollars into?', 'compare JUP and BONK']) {
    const result = await runAskAgent(null, {
      question,
      offline: true,
      mode: 'fixture',
    });
    const answer = String(result.answer);
    assert.match(answer, /\| Pool \| Reserves \| 24h volume \| 24h change \|/);
    assert.match(answer, /\| 1 \|/);
    assert.match(answer, /\| 2 \|/);
    assert.match(answer, /\| 3 \|/);
    assert.doesNotMatch(answer, /Pool count: 8|\| 8 \|/);
  }
});

test('ask plan tool calls pass real input-schema validation (including onchain after mint resolve)', async () => {
  const questions = [
    'is JUP OK to swap 500 dollars into?',
    'compare JUP and BONK',
    'show trending coins',
    'list tokenized stocks',
  ];
  for (const question of questions) {
    const result = await runAskAgent(null, { question, offline: true, mode: 'fixture' });
    const plan = result.plan as { calls: Array<{ tool: string; args: Record<string, unknown> }> };
    assert.ok(plan.calls.length >= 1, `expected calls for ${question}`);
    for (const call of plan.calls) {
      assert.doesNotThrow(
        () => parseToolInput(call.tool as Parameters<typeof parseToolInput>[0], call.args),
        `schema rejected ${call.tool} args for ${question}: ${JSON.stringify(call.args)}`,
      );
      if (call.tool === 'falcon_cg_onchain_token') {
        assert.equal('coinId' in call.args, false, 'onchain_token must not receive coinId');
      }
    }
  }
});
