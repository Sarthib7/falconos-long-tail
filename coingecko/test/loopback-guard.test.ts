import assert from 'node:assert/strict';
import test from 'node:test';
import { allowedLoopbackHosts, rejectHostHeader } from '../loopback-guard.ts';

test('loopback Host allowlist accepts localhost and 127.0.0.1', () => {
  const allowed = allowedLoopbackHosts(8788);
  assert.ok(allowed.has('127.0.0.1:8788'));
  assert.ok(allowed.has('localhost:8788'));
  assert.equal(rejectHostHeader('127.0.0.1:8788', 8788), null);
  assert.equal(rejectHostHeader('localhost:8788', 8788), null);
});

test('loopback Host allowlist rejects foreign hosts and accepts configured host', () => {
  assert.match(String(rejectHostHeader('evil.example', 8788)), /refuses Host/);
  assert.equal(rejectHostHeader('demo.local:8788', 8788, 'demo.local'), null);
  assert.equal(rejectHostHeader(undefined, 8788), null);
});
