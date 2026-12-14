import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertSolanaReadonlyTool,
  callSolanaReadonlyTool,
  isSolanaReadonlyTool,
} from '../solana-readonly.ts';
import { CoinGeckoError } from '../errors.ts';

test('allowlists public graph and refuses prepare_transaction', () => {
  assert.equal(isSolanaReadonlyTool('falcon_public_graph'), true);
  assert.throws(
    () => assertSolanaReadonlyTool('falcon_prepare_transaction'),
    (error: unknown) => error instanceof CoinGeckoError && /refused|allowlist/i.test(error.message),
  );
});

test('callSolanaReadonlyTool refuses write tools without dispatch', async () => {
  const outcome = await callSolanaReadonlyTool('falcon_submit_signed', {}, { offline: true });
  assert.equal(outcome.refused, true);
  assert.equal(outcome.ok, false);
  assert.match(String((outcome.body.error as { message?: string })?.message), /refused|allowlist/i);
});

test('callSolanaReadonlyTool returns fixture body for allowlisted tools offline', async () => {
  const outcome = await callSolanaReadonlyTool('falcon_public_graph', {}, { offline: true });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.refused, undefined);
  assert.equal(outcome.body.kind, 'solana_readonly_fixture');
});

test('mesh routes match the Mesh contract: methods and public research paths', async () => {
  // Regression: wallet status was dispatched as GET (Mesh is POST-only) and
  // research paths pointed at nonexistent /v1/research/* routes.
  const calls: Array<{ url: string; method: string }> = [];
  const capture = (async (url: unknown, init?: { method?: string }) => {
    calls.push({ url: String(url), method: String(init?.method || 'GET') });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as unknown as typeof fetch;
  const mesh = 'http://mesh.test';

  await callSolanaReadonlyTool('falcon_wallet_status', { address: 'x' }, { meshApiUrl: mesh, fetchImpl: capture });
  assert.deepEqual(calls.at(-1), { url: 'http://mesh.test/v1/wallet/status', method: 'POST' });

  await callSolanaReadonlyTool('falcon_decode_transaction', { data: 'x' }, { meshApiUrl: mesh, fetchImpl: capture });
  assert.deepEqual(calls.at(-1), { url: 'http://mesh.test/v1/transactions/decode', method: 'POST' });

  await callSolanaReadonlyTool('falcon_research_case', {}, { meshApiUrl: mesh, fetchImpl: capture });
  assert.deepEqual(calls.at(-1), { url: 'http://mesh.test/v1/public/research/near/case', method: 'GET' });

  await callSolanaReadonlyTool(
    'falcon_research_case',
    { caseId: '123e4567-e89b-42d3-a456-426614174000' },
    { meshApiUrl: mesh, fetchImpl: capture },
  );
  assert.deepEqual(calls.at(-1), {
    url: 'http://mesh.test/v1/public/research/near/cases/123e4567-e89b-42d3-a456-426614174000',
    method: 'GET',
  });

  await callSolanaReadonlyTool(
    'falcon_replay_research_case',
    { caseId: '123e4567-e89b-42d3-a456-426614174000' },
    { meshApiUrl: mesh, fetchImpl: capture },
  );
  assert.deepEqual(calls.at(-1), { url: 'http://mesh.test/v1/public/research/near/replay', method: 'POST' });

  await callSolanaReadonlyTool(
    'falcon_research_source',
    { revisionId: '123e4567-e89b-42d3-a456-426614174000' },
    { meshApiUrl: mesh, fetchImpl: capture },
  );
  assert.deepEqual(calls.at(-1), {
    url: 'http://mesh.test/v1/public/research/near/sources/123e4567-e89b-42d3-a456-426614174000',
    method: 'GET',
  });
});
