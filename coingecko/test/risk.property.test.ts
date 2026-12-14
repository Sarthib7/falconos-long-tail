import assert from 'node:assert/strict';
import test from 'node:test';
import { scorePreswapRisk, type RiskScoreInput } from '../flows/risk.ts';

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Lightweight property checks over generated score inputs. */
test('risk score is monotonic in thin liquidity and high volatility', () => {
  for (let i = 0; i < 50; i += 1) {
    const base: RiskScoreInput = {
      totalReserveUsd: 500_000,
      volumeH24Usd: 100_000,
      absChangeH24Pct: 2,
      absChangeH1Pct: 1,
      poolAgeHours: 720,
      topPoolShare: 0.4,
      poolCount: 3,
      notionalUsd: 100,
    };
    const healthy = scorePreswapRisk(base);
    const thinner = scorePreswapRisk({ ...base, totalReserveUsd: 1_000 });
    const volatile = scorePreswapRisk({ ...base, absChangeH24Pct: 55 });
    assert.ok(thinner.score >= healthy.score);
    assert.ok(volatile.score >= healthy.score);
    assert.ok(healthy.score >= 0 && healthy.score <= 100);
    assert.ok(thinner.score >= 0 && thinner.score <= 100);
  }
});

test('risk score never invents LOW_CONCERN when pool data is absent', () => {
  for (let i = 0; i < 20; i += 1) {
    const scored = scorePreswapRisk({
      totalReserveUsd: null,
      volumeH24Usd: null,
      absChangeH24Pct: null,
      absChangeH1Pct: null,
      poolAgeHours: null,
      topPoolShare: null,
      poolCount: 0,
      notionalUsd: clamp(i * 10, 0, 1000),
    });
    assert.equal(scored.verdict, 'INSUFFICIENT_DATA');
    assert.equal(scored.score, 100);
  }
});

test('young pools raise concern versus aged pools with same depth', () => {
  const aged = scorePreswapRisk({
    totalReserveUsd: 80_000,
    volumeH24Usd: 10_000,
    absChangeH24Pct: 5,
    absChangeH1Pct: 1,
    poolAgeHours: 1000,
    topPoolShare: 0.5,
    poolCount: 2,
    notionalUsd: 50,
  });
  const young = scorePreswapRisk({
    totalReserveUsd: 80_000,
    volumeH24Usd: 10_000,
    absChangeH24Pct: 5,
    absChangeH1Pct: 1,
    poolAgeHours: 2,
    topPoolShare: 0.5,
    poolCount: 2,
    notionalUsd: 50,
  });
  assert.ok(young.score > aged.score);
  assert.ok(young.flags.some((flag) => flag.code === 'YOUNG_POOL'));
});
