import assert from 'node:assert/strict';
import test from 'node:test';
import { handleMcpMessage, toolList } from '../mcp-stdio.ts';

test('MCP tools/list exposes falcon_cg_* including ask', async () => {
  const names = toolList()
    .map((tool) => tool.name)
    .sort();
  assert.ok(names.includes('falcon_cg_ask'));
  assert.ok(names.includes('falcon_cg_preswap_risk'));
  assert.equal(names.length, 10);

  const listed = await handleMcpMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.equal(listed?.result && Array.isArray((listed.result as { tools: unknown[] }).tools), true);
});

test('MCP tools/call falcon_cg_ask returns cited fixture answer', async () => {
  const response = await handleMcpMessage({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: {
      name: 'falcon_cg_ask',
      arguments: {
        question: 'Is JUP OK to swap 500 dollars into, and how does it compare to BONK?',
        offline: true,
        mode: 'fixture',
      },
    },
  });
  assert.ok(response);
  const result = response.result as {
    content: Array<{ text: string }>;
    structuredContent: Record<string, unknown>;
    isError?: boolean;
  };
  assert.equal(result.isError, false);
  assert.match(result.content[0]?.text || '', /ask_answer|LOW_CONCERN|BONK|Demo fixture data/i);
  assert.doesNotMatch(result.content[0]?.text || '', /sk-[A-Za-z0-9]{10,}/);
  assert.equal(result.structuredContent.kind, 'ask_answer');
  assert.equal(result.structuredContent.dataMode, 'fixture');
  assert.match(String(result.structuredContent.answer || ''), /Demo fixture data, not live CoinGecko data/);
  assert.doesNotMatch(String(result.structuredContent.answer || ''), /Data by Coingecko API/);
  assert.equal(result.structuredContent.attribution, 'Fixture shapes modelled on the CoinGecko API. Not live data.');
  const nested = result.structuredContent.toolResults as Array<{ attribution?: string }>;
  assert.ok(Array.isArray(nested) && nested.length > 0);
  for (const row of nested) {
    assert.equal(row.attribution, 'Fixture shapes modelled on the CoinGecko API. Not live data.');
    assert.doesNotMatch(String(row.attribution), /Data by Coingecko API/);
  }
});

test('MCP initialize negotiates Streamable HTTP protocol version', async () => {
  const response = await handleMcpMessage({
    jsonrpc: '2.0',
    id: 3,
    method: 'initialize',
    params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '0' } },
  });
  assert.equal((response?.result as { protocolVersion?: string })?.protocolVersion, '2025-03-26');
});

test('MCP notifications/initialized returns null (HTTP layer sends 202)', async () => {
  const response = await handleMcpMessage({
    jsonrpc: '2.0',
    method: 'notifications/initialized',
  });
  assert.equal(response, null);
});

test('public falcon_cg_ask schema rejects codex mode', async () => {
  const { askInputSchema } = await import('../schemas.ts');
  assert.throws(() => askInputSchema.parse({ question: 'research SOL', mode: 'codex' }));
});
