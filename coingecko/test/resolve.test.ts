import assert from 'node:assert/strict';
import test from 'node:test';
import { FIXTURE_SOLANA_MINTS, resolveMintFixture, resolveSolanaMint } from '../resolve.ts';

test('fixture resolves JUP coin id to Solana mint', () => {
  const resolved = resolveMintFixture({ coinId: 'jupiter-exchange-solana' });
  assert.equal(resolved.contractAddress, FIXTURE_SOLANA_MINTS['jupiter-exchange-solana']);
  assert.equal(resolved.ambiguous, false);
});

test('fixture resolves jup symbol to jupiter mint', () => {
  const resolved = resolveMintFixture({ symbol: 'jup' });
  assert.equal(resolved.coinId, 'jupiter-exchange-solana');
  assert.equal(resolved.contractAddress, 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN');
});

test('offline resolveSolanaMint uses fixture table', async () => {
  const resolved = await resolveSolanaMint(null, { coinId: 'bonk' }, { offline: true });
  assert.equal(resolved.contractAddress, FIXTURE_SOLANA_MINTS.bonk);
});
