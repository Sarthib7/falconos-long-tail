import assert from 'node:assert/strict';
import test from 'node:test';

// Regression: /api/devnet/submit must refuse bytes that do not match a gated
// preparation — before the fix it relayed any caller-supplied signed bytes.
test('submit refuses a transaction with no matching gated preparation', async () => {
  const { server } = await import('../demo/server.ts');
  const { loadSolanaWeb3 } = await import('../devnet/solana-load.ts');
  const web3 = loadSolanaWeb3();
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const base = `http://127.0.0.1:${address.port}`;

    // Unparsable bytes -> 400, no network use.
    const bad = await fetch(`${base}/api/devnet/submit`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ signedTransactionBase64: Buffer.from('not-a-transaction').toString('base64') }),
    });
    assert.equal(bad.status, 400);
    assert.equal(((await bad.json()) as any).error.code, 'UNPARSABLE_TRANSACTION');

    // A well-formed but ungated transaction -> 403, still no network use.
    const payer = web3.Keypair.generate();
    const tx = new web3.Transaction();
    tx.feePayer = payer.publicKey;
    tx.recentBlockhash = '11111111111111111111111111111111';
    tx.add(web3.SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: web3.Keypair.generate().publicKey, lamports: 1 }));
    const gated = await fetch(`${base}/api/devnet/submit`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ signedTransactionBase64: tx.serialize({ requireAllSignatures: false }).toString('base64') }),
    });
    assert.equal(gated.status, 403);
    assert.equal(((await gated.json()) as any).error.code, 'UNGATED_TRANSACTION');
  } finally {
    server.close();
  }
});
