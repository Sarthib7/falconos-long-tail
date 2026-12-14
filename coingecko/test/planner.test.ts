import assert from 'node:assert/strict';
import test from 'node:test';
import { runAskAgent } from '../flows/ask.ts';
import {
  applySanitizedCalls,
  buildPlannerOpenAiTools,
  plannedCallsFromToolCalls,
  planQuestion,
  planQuestionDeterministic,
  planQuestionWithLlm,
  sanitizePlannedCalls,
  symbolToCoinIdHints,
} from '../planner.ts';

test('swap phrasing with symbol routes to preswap risk and parses notional', () => {
  const plan = planQuestionDeterministic('is JUP OK to swap 500 dollars into?', 'fixture');
  assert.equal(plan.intent, 'preswap_risk');
  assert.equal(plan.calls[0]?.tool, 'falcon_cg_preswap_risk');
  assert.equal(plan.calls[0]?.args.coinId, 'jupiter-exchange-solana');
  assert.equal(plan.calls[0]?.args.notionalUsd, 500);
  assert.equal(plan.calls[0]?.args.contractAddress, undefined);
});

test('swap phrasing with mint + dollar amount routes to preswap risk', () => {
  const plan = planQuestionDeterministic(
    'is mint JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN OK to swap $500 into?',
    'fixture',
  );
  assert.equal(plan.intent, 'preswap_risk');
  assert.equal(plan.calls[0]?.args.contractAddress, 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN');
  assert.equal(plan.calls[0]?.args.notionalUsd, 500);
  assert.ok(plan.calls.some((call) => call.tool === 'falcon_cg_onchain_token'));
});

test('watch phrasing selects watchlist with percent threshold', () => {
  const plan = planQuestionDeterministic('watch BONK and WIF for 10% moves', 'heuristic');
  assert.equal(plan.intent, 'watchlist');
  assert.equal(plan.calls[0]?.tool, 'falcon_cg_watchlist_monitor');
  const items = plan.calls[0]?.args.items as Array<{ coinId: string }>;
  assert.deepEqual(
    items.map((item) => item.coinId).sort(),
    ['bonk', 'dogwifcoin'],
  );
  assert.equal(plan.calls[0]?.args.priceMovePctThreshold, 10);
});

test('research phrasing selects token research', () => {
  const plan = planQuestionDeterministic('research report on SOL');
  assert.equal(plan.intent, 'research');
  assert.equal(plan.calls[0]?.tool, 'falcon_cg_token_research');
  assert.equal(plan.calls[0]?.args.coinId, 'solana');
});

test('compare phrasing selects markets comparison', () => {
  const plan = planQuestionDeterministic('compare BONK vs WIF');
  assert.equal(plan.intent, 'compare');
  assert.equal(plan.calls[0]?.tool, 'falcon_cg_coin_markets');
});

test('swap + compare plans risk for every named asset plus markets', () => {
  const plan = planQuestionDeterministic(
    'Is JUP OK to swap 500 dollars into, and how does it compare to BONK?',
    'heuristic',
  );
  assert.equal(plan.intent, 'compare');
  const riskCalls = plan.calls.filter((call) => call.tool === 'falcon_cg_preswap_risk');
  assert.equal(riskCalls.length, 2);
  const coinIds = riskCalls.map((call) => call.args.coinId).sort();
  assert.deepEqual(coinIds, ['bonk', 'jupiter-exchange-solana']);
  assert.ok(riskCalls.every((call) => call.args.notionalUsd === 500));
  assert.ok(plan.calls.some((call) => call.tool === 'falcon_cg_coin_markets'));
});

test('mint-named comparisons plan onchain context for both sides', () => {
  // Regression: comparisons of assets named by mint dropped one side (no
  // coin_markets exists for mints); both mints now get research + onchain rows.
  const mintA = 'So11111111111111111111111111111111111111112';
  const mintB = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
  const plan = planQuestionDeterministic(`compare ${mintA} vs ${mintB}`, 'heuristic');
  assert.equal(plan.intent, 'compare');
  const onchain = plan.calls.filter((call) => call.tool === 'falcon_cg_onchain_token');
  assert.equal(onchain.length, 2);
  const research = plan.calls.filter((call) => call.tool === 'falcon_cg_token_research');
  assert.equal(research.length, 2);
});

test('unknown phrasing falls back with unknown intent', () => {
  const plan = planQuestionDeterministic('asdf qwerty zxcv');
  assert.equal(plan.intent, 'unknown');
  assert.equal(plan.calls[0]?.tool, 'falcon_cg_token_research');
  assert.ok(plan.notes.some((note) => /unknown|classif/i.test(note)));
});

test('planner maps trending and tokenized stock intents', () => {
  assert.equal(planQuestionDeterministic('show trending coins').intent, 'trending');
  assert.equal(planQuestionDeterministic('list tokenized stocks').intent, 'tokenized_stocks');
});

test('sanitizePlannedCalls drops unknown tools and invalid args', () => {
  const { calls, dropped } = sanitizePlannedCalls([
    {
      tool: 'falcon_cg_preswap_risk',
      args: { coinId: 'jupiter-exchange-solana', notionalUsd: 500 },
      reason: 'ok',
    },
    { tool: 'falcon_not_a_real_tool', args: {}, reason: 'bogus' },
    { tool: 'falcon_cg_onchain_token', args: { coinId: 'bonk' }, reason: 'missing mint' },
    { tool: 'falcon_cg_ask', args: { question: 'x' }, reason: 'no recursion' },
  ]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.tool, 'falcon_cg_preswap_risk');
  assert.ok(dropped.some((note) => /falcon_not_a_real_tool/.test(note)));
  assert.ok(dropped.some((note) => /falcon_cg_onchain_token/.test(note)));
  assert.ok(dropped.some((note) => /falcon_cg_ask|disallowed/.test(note)));
});

test('malformed LLM plan fixture keeps valid calls without fallbackReason', async () => {
  const question = 'Is JUP OK to swap 500 dollars into, and how does it compare to BONK?';
  const shell: Parameters<typeof applySanitizedCalls>[0] = {
    mode: 'llm',
    question,
    intent: 'compare',
    calls: [],
    solanaToolsSuggested: [],
    notes: [],
  };
  const repaired = applySanitizedCalls(shell, [
    { tool: 'falcon_invented_tool', args: {}, reason: 'hallucinated' },
    { tool: 'falcon_cg_onchain_token', args: {}, reason: 'missing contractAddress' },
    {
      tool: 'falcon_cg_preswap_risk',
      args: { coinId: 'jupiter-exchange-solana', notionalUsd: 500 },
      reason: 'keep',
    },
    {
      tool: 'falcon_cg_preswap_risk',
      args: { coinId: 'bonk', notionalUsd: 500 },
      reason: 'keep',
    },
  ]);
  assert.equal(repaired.mode, 'llm');
  assert.equal(repaired.calls.length, 2);
  assert.equal(repaired.fallbackReason, undefined);
  assert.ok(repaired.notes.some((note) => /Dropped invalid/.test(note)));

  const allBad = applySanitizedCalls(
    { ...shell, calls: [], notes: [] },
    [{ tool: 'nope', args: {}, reason: 'x' }],
  );
  assert.equal(allBad.mode, 'heuristic');
  assert.ok(allBad.fallbackReason);
  assert.doesNotMatch(String(allBad.fallbackReason), /sk-/);
  assert.ok(allBad.calls.length >= 1);

  const result = await runAskAgent(null, { question, offline: true, mode: 'fixture' });
  assert.equal(result.kind, 'ask_answer');
  assert.ok(result.plannerMode);
  assert.ok(result.writerMode);
  assert.doesNotThrow(() => String(result.answer));
});

test('OpenAI planner tools expose allowlisted schemas and symbol hints', () => {
  const tools = buildPlannerOpenAiTools();
  const names = tools.map((tool) => tool.function.name).sort();
  assert.deepEqual(names, [
    'falcon_cg_coin_by_contract',
    'falcon_cg_coin_markets',
    'falcon_cg_onchain_token',
    'falcon_cg_preswap_risk',
    'falcon_cg_simple_price',
    'falcon_cg_token_research',
    'falcon_cg_tokenized_stocks',
    'falcon_cg_trending',
    'falcon_cg_watchlist_monitor',
  ]);
  assert.ok(!names.includes('falcon_cg_ask'));
  const risk = tools.find((tool) => tool.function.name === 'falcon_cg_preswap_risk');
  assert.ok(risk);
  assert.equal((risk.function.parameters as { $schema?: string }).$schema, undefined);
  assert.match(symbolToCoinIdHints(), /JUP \/ Jupiter → jupiter-exchange-solana/);
  assert.match(symbolToCoinIdHints(), /WIF \/ dogwifhat → dogwifcoin/);
});

test('recorded OpenAI tool-call payload plans compare without fallback', async () => {
  const previous = {
    base: process.env.FALCON_LLM_BASE_URL,
    key: process.env.FALCON_LLM_API_KEY,
    model: process.env.FALCON_LLM_MODEL,
  };
  process.env.FALCON_LLM_BASE_URL = 'https://example.invalid/v1';
  process.env.FALCON_LLM_API_KEY = 'sk-test-recorded';
  process.env.FALCON_LLM_MODEL = 'gpt-4.1-mini';

  const recorded = {
    choices: [
      {
        message: {
          role: 'assistant',
          content: null,
          tool_calls: [
            {
              id: 'call_jup',
              type: 'function',
              function: {
                name: 'falcon_cg_preswap_risk',
                arguments: JSON.stringify({
                  coinId: 'jupiter-exchange-solana',
                  notionalUsd: 500,
                }),
              },
            },
            {
              id: 'call_bonk',
              type: 'function',
              function: {
                name: 'falcon_cg_preswap_risk',
                arguments: JSON.stringify({ coinId: 'bonk', notionalUsd: 500 }),
              },
            },
            {
              id: 'call_markets',
              type: 'function',
              function: {
                name: 'falcon_cg_coin_markets',
                arguments: JSON.stringify({
                  ids: 'jupiter-exchange-solana,bonk',
                  vsCurrency: 'usd',
                }),
              },
            },
          ],
        },
      },
    ],
  };

  let requestBodies: unknown[] = [];
  const fetchImpl: typeof fetch = async (_url, init) => {
    requestBodies.push(JSON.parse(String(init?.body || '{}')));
    return new Response(JSON.stringify(recorded), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  try {
    const plan = await planQuestionWithLlm(
      'Is JUP OK to swap 500 dollars into, and how does it compare to BONK?',
      { fetchImpl },
    );
    assert.equal(plan.mode, 'llm');
    assert.equal(plan.fallbackReason, undefined);
    assert.equal(plan.intent, 'compare');
    assert.equal(plan.calls.length, 3);
    assert.ok(plan.calls.every((call) => String(call.tool) !== 'falcon_cg_ask'));

    const body = requestBodies[0] as {
      tools?: Array<{ function: { name: string; parameters: Record<string, unknown> } }>;
      tool_choice?: string;
    };
    assert.equal(body.tool_choice, 'required');
    assert.ok(Array.isArray(body.tools));
    assert.ok(body.tools!.some((tool) => tool.function.name === 'falcon_cg_preswap_risk'));
    assert.ok(body.tools!.every((tool) => tool.function.parameters.$schema === undefined));

    const toolCalls = recorded.choices[0]?.message.tool_calls;
    assert.ok(toolCalls);
    const parsed = plannedCallsFromToolCalls(toolCalls as never);
    assert.equal(parsed.length, 3);
    assert.equal(parsed[0]?.args.coinId, 'jupiter-exchange-solana');
  } finally {
    if (previous.base === undefined) delete process.env.FALCON_LLM_BASE_URL;
    else process.env.FALCON_LLM_BASE_URL = previous.base;
    if (previous.key === undefined) delete process.env.FALCON_LLM_API_KEY;
    else process.env.FALCON_LLM_API_KEY = previous.key;
    if (previous.model === undefined) delete process.env.FALCON_LLM_MODEL;
    else process.env.FALCON_LLM_MODEL = previous.model;
  }
});

test('LLM planner repair-retries once when first tool calls are invalid', async () => {
  const previous = {
    base: process.env.FALCON_LLM_BASE_URL,
    key: process.env.FALCON_LLM_API_KEY,
    model: process.env.FALCON_LLM_MODEL,
  };
  process.env.FALCON_LLM_BASE_URL = 'https://example.invalid/v1';
  process.env.FALCON_LLM_API_KEY = 'sk-test-repair';
  process.env.FALCON_LLM_MODEL = 'gpt-4.1-mini';

  let round = 0;
  const fetchImpl: typeof fetch = async () => {
    round += 1;
    if (round === 1) {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [
                  {
                    id: 'call_bad',
                    type: 'function',
                    function: {
                      name: 'falcon_cg_research',
                      arguments: '{}',
                    },
                  },
                  {
                    id: 'call_risk',
                    type: 'function',
                    function: {
                      name: 'falcon_cg_preswap_risk',
                      arguments: '{}',
                    },
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [
                {
                  id: 'call_wif',
                  type: 'function',
                  function: {
                    name: 'falcon_cg_token_research',
                    arguments: JSON.stringify({ coinId: 'dogwifcoin' }),
                  },
                },
              ],
            },
          },
        ],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };

  try {
    const plan = await planQuestionWithLlm('research WIF', { fetchImpl });
    assert.equal(round, 2);
    assert.equal(plan.mode, 'llm');
    assert.equal(plan.fallbackReason, undefined);
    assert.equal(plan.calls.length, 1);
    assert.equal(plan.calls[0]?.tool, 'falcon_cg_token_research');
    assert.equal(plan.calls[0]?.args.coinId, 'dogwifcoin');
  } finally {
    if (previous.base === undefined) delete process.env.FALCON_LLM_BASE_URL;
    else process.env.FALCON_LLM_BASE_URL = previous.base;
    if (previous.key === undefined) delete process.env.FALCON_LLM_API_KEY;
    else process.env.FALCON_LLM_API_KEY = previous.key;
    if (previous.model === undefined) delete process.env.FALCON_LLM_MODEL;
    else process.env.FALCON_LLM_MODEL = previous.model;
  }
});

test('extractUsd keeps thousand separators ($10,000 → 10000)', () => {
  const plan = planQuestionDeterministic('is BONK OK to swap $10,000 into?', 'heuristic');
  const risk = plan.calls.find((call) => call.tool === 'falcon_cg_preswap_risk');
  assert.equal(risk?.args.notionalUsd, 10_000);
});

test('swap compare with coin id + mint plans risk for both assets', () => {
  const mint = 'So11111111111111111111111111111111111111112';
  const plan = planQuestionDeterministic(
    `Compare BONK vs ${mint} for a $500 swap`,
    'heuristic',
  );
  assert.equal(plan.intent, 'compare');
  const riskCalls = plan.calls.filter((call) => call.tool === 'falcon_cg_preswap_risk');
  assert.ok(riskCalls.some((call) => call.args.coinId === 'bonk'));
  assert.ok(riskCalls.some((call) => call.args.contractAddress === mint));
});

test('plain compare with one coin id and one mint keeps both sides', () => {
  const mint = 'So11111111111111111111111111111111111111112';
  const plan = planQuestionDeterministic(`compare BONK vs ${mint}`, 'heuristic');
  assert.equal(plan.intent, 'compare');
  assert.ok(plan.calls.some((call) => call.tool === 'falcon_cg_token_research' && call.args.coinId === 'bonk'));
  assert.ok(
    plan.calls.some(
      (call) => call.tool === 'falcon_cg_token_research' && call.args.contractAddress === mint,
    ),
  );
});

test('planQuestion gates codex off public routes without allowCodex', async () => {
  const plan = await planQuestion('research SOL', { mode: 'codex', allowCodex: false });
  assert.notEqual(plan.mode, 'codex');
  assert.match(String(plan.fallbackReason || plan.notes.join(' ')), /codex|public|heuristic/i);
});

test('planQuestion codex missing path fails with clear FALCON_CODEX_PATH message', async () => {
  const prior = process.env.FALCON_CODEX_PATH;
  process.env.FALCON_CODEX_PATH = '/tmp/falcon-codex-does-not-exist-53b8';
  try {
    const plan = await planQuestion('research SOL', { mode: 'codex', allowCodex: true });
    assert.notEqual(plan.mode, 'codex');
    assert.match(String(plan.fallbackReason || plan.notes.join(' ')), /FALCON_CODEX_PATH|codex/i);
  } finally {
    if (prior == null) delete process.env.FALCON_CODEX_PATH;
    else process.env.FALCON_CODEX_PATH = prior;
  }
});
