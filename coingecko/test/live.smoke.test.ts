import assert from 'node:assert/strict';
import test from 'node:test';
import { createCoinGeckoClient } from '../client.ts';
import { COINGECKO_ATTRIBUTION } from '../attribution.ts';
import { runTokenResearch } from '../flows/research.ts';

// Live smoke is gated on a real key in the local environment. Agent/CI VMs do not
// receive keys; recorded fixtures cover automated verification.
const enabled = Boolean(process.env.COINGECKO_API_KEY?.trim());

test(
  'live smoke: solana simple research against Coingecko',
  { skip: enabled ? false : 'set COINGECKO_API_KEY to enable live smoke' },
  async () => {
    const client = createCoinGeckoClient();
    const report = await runTokenResearch(client, { coinId: 'solana' });
    assert.equal(report.attribution, COINGECKO_ATTRIBUTION);
    assert.equal(report.kind, 'token_research_report');
    const price = (report.market as { priceUsd: number | null }).priceUsd;
    assert.ok(price == null || (typeof price === 'number' && price > 0));
  },
);
