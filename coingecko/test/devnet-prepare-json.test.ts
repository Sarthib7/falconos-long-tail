import assert from 'node:assert/strict';
import test from 'node:test';

test('loopback listener refuses cross-origin browser calls', async () => {
  const { server } = await import('../demo/server.ts');
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const base = `http://127.0.0.1:${address.port}`;
    const blocked = await fetch(`${base}/api/devnet/prepare`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
      body: JSON.stringify({ fromAddress: '11111111111111111111111111111111', amountUsdc: 0.1 }),
    });
    assert.equal(blocked.status, 403);
    assert.equal(((await blocked.json()) as any).error.code, 'BAD_ORIGIN');

    // Loopback origins still work.
    const allowed = await fetch(`${base}/api/meta`, {
      headers: { origin: 'http://127.0.0.1:8793' },
    });
    assert.equal(allowed.status, 200);
  } finally {
    server.close();
  }
});

// Regression: gate results carry bigint fields (amountBaseUnits) that crash
// JSON.stringify — before the fix, /api/devnet/prepare died mid-handler and the
// wallet panel never received even the refusal reason.
test('devnet prepare over the 5 USDC cap returns a parseable GATED refusal', async () => {
  const { server } = await import('../demo/server.ts');
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const res = await fetch(`http://127.0.0.1:${address.port}/api/devnet/prepare`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fromAddress: '11111111111111111111111111111111', amountUsdc: 6, offline: true }),
    });
    assert.equal(res.status, 400);
    // Must parse — before the fix this response never arrived because
    // JSON.stringify threw TypeError on the bigint in the gate object.
    const body = (await res.json()) as Record<string, unknown>;
    const error = body.error as Record<string, unknown>;
    assert.equal(error.code, 'GATED');
    assert.match(String(error.message), /cap/i);
    const gate = body.gate as Record<string, unknown>;
    assert.equal(gate.allowed, false);
    // bigint must be stringified at the JSON boundary.
    assert.equal(typeof gate.amountBaseUnits, 'string');
    assert.equal(gate.amountBaseUnits, '0');
  } finally {
    server.close();
  }
});

test('zero amountUsdc is not rewritten to 0.1', async () => {
  const { server } = await import('../demo/server.ts');
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const res = await fetch(`http://127.0.0.1:${address.port}/api/devnet/prepare`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fromAddress: '11111111111111111111111111111111', amountUsdc: 0, offline: true }),
    });
    assert.equal(res.status, 400);
    const body = (await res.json()) as Record<string, unknown>;
    const gate = body.gate as Record<string, unknown>;
    assert.equal(gate.allowed, false);
    assert.equal(gate.amountUsdc, 0);
    assert.match(String((body.error as { message?: string }).message || gate.reason), /positive|amount/i);
  } finally {
    server.close();
  }
});

test('loopback listener refuses non-allowlisted Host header', async () => {
  const http = await import('node:http');
  const { server } = await import('../demo/server.ts');
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const body = await new Promise<{ status: number; json: any }>((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port: address.port,
          path: '/api/meta',
          method: 'GET',
          headers: { Host: 'evil.example' },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
          res.on('end', () => {
            resolve({
              status: res.statusCode || 0,
              json: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'),
            });
          });
        },
      );
      req.on('error', reject);
      req.end();
    });
    assert.equal(body.status, 403);
    assert.equal(body.json.error.code, 'BAD_HOST');
  } finally {
    server.close();
  }
});
