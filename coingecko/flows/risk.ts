import { withDisclosure } from '../attribution.ts';
import { CoinGeckoClient, type JsonValue } from '../client.ts';
import { CoinGeckoError } from '../errors.ts';

const SOLANA_ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export type RiskVerdict = 'LOW_CONCERN' | 'ELEVATED' | 'HIGH_CONCERN' | 'INSUFFICIENT_DATA';

export interface PreswapRiskInput {
  contractAddress?: string;
  network?: string;
  coinId?: string;
  /** Optional notional USD size for depth context; observational only. */
  notionalUsd?: number;
}

export interface RiskFlag {
  code: string;
  severity: 'info' | 'watch' | 'elevated' | 'high';
  reason: string;
  evidence: Record<string, unknown>;
}

export interface RiskScoreInput {
  totalReserveUsd: number | null;
  volumeH24Usd: number | null;
  absChangeH24Pct: number | null;
  absChangeH1Pct: number | null;
  poolAgeHours: number | null;
  topPoolShare: number | null;
  poolCount: number;
  notionalUsd: number | null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

function num(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function poolAgeHours(createdAt: unknown, nowMs: number): number | null {
  if (typeof createdAt !== 'string' || !createdAt) return null;
  const ms = Date.parse(createdAt);
  if (!Number.isFinite(ms) || ms > nowMs) return null;
  return (nowMs - ms) / 3_600_000;
}

/**
 * Deterministic risk scoring for property tests.
 * Higher score => more concern. Clamped 0..100.
 */
export function scorePreswapRisk(input: RiskScoreInput): { score: number; flags: RiskFlag[]; verdict: RiskVerdict } {
  const flags: RiskFlag[] = [];
  let score = 0;

  if (input.totalReserveUsd == null && input.poolCount === 0) {
    return {
      score: 100,
      verdict: 'INSUFFICIENT_DATA',
      flags: [
        {
          code: 'NO_POOL_DATA',
          severity: 'high',
          reason: 'No pool or reserve observation was available',
          evidence: {},
        },
      ],
    };
  }

  if (input.totalReserveUsd != null) {
    if (input.totalReserveUsd < 5_000) {
      score += 35;
      flags.push({
        code: 'THIN_LIQUIDITY',
        severity: 'high',
        reason: 'Total observed pool reserve is below $5,000',
        evidence: { totalReserveUsd: input.totalReserveUsd },
      });
    } else if (input.totalReserveUsd < 50_000) {
      score += 20;
      flags.push({
        code: 'MODEST_LIQUIDITY',
        severity: 'elevated',
        reason: 'Total observed pool reserve is below $50,000',
        evidence: { totalReserveUsd: input.totalReserveUsd },
      });
    } else if (input.totalReserveUsd < 250_000) {
      score += 8;
      flags.push({
        code: 'MODERATE_LIQUIDITY',
        severity: 'watch',
        reason: 'Total observed pool reserve is below $250,000',
        evidence: { totalReserveUsd: input.totalReserveUsd },
      });
    }
  } else {
    score += 15;
    flags.push({
      code: 'LIQUIDITY_UNKNOWN',
      severity: 'elevated',
      reason: 'Reserve USD was not present in the observation',
      evidence: {},
    });
  }

  if (input.notionalUsd != null && input.totalReserveUsd != null && input.totalReserveUsd > 0) {
    const impact = input.notionalUsd / input.totalReserveUsd;
    if (impact > 0.1) {
      score += 25;
      flags.push({
        code: 'NOTIONAL_VS_DEPTH',
        severity: 'high',
        reason: 'Requested notional exceeds 10% of observed reserves',
        evidence: { notionalUsd: input.notionalUsd, totalReserveUsd: input.totalReserveUsd, ratio: impact },
      });
    } else if (impact > 0.02) {
      score += 12;
      flags.push({
        code: 'NOTIONAL_VS_DEPTH',
        severity: 'elevated',
        reason: 'Requested notional exceeds 2% of observed reserves',
        evidence: { notionalUsd: input.notionalUsd, totalReserveUsd: input.totalReserveUsd, ratio: impact },
      });
    }
  }

  const vol = input.absChangeH1Pct ?? input.absChangeH24Pct;
  if (vol != null) {
    if (vol >= 40) {
      score += 25;
      flags.push({
        code: 'HIGH_VOLATILITY',
        severity: 'high',
        reason: 'Observed absolute price change is at least 40%',
        evidence: { absChangePct: vol },
      });
    } else if (vol >= 15) {
      score += 12;
      flags.push({
        code: 'ELEVATED_VOLATILITY',
        severity: 'elevated',
        reason: 'Observed absolute price change is at least 15%',
        evidence: { absChangePct: vol },
      });
    }
  }

  if (input.poolAgeHours != null) {
    if (input.poolAgeHours < 24) {
      score += 20;
      flags.push({
        code: 'YOUNG_POOL',
        severity: 'high',
        reason: 'Newest observed pool is less than 24 hours old',
        evidence: { poolAgeHours: input.poolAgeHours },
      });
    } else if (input.poolAgeHours < 168) {
      score += 10;
      flags.push({
        code: 'RECENT_POOL',
        severity: 'elevated',
        reason: 'Newest observed pool is less than 7 days old',
        evidence: { poolAgeHours: input.poolAgeHours },
      });
    }
  } else {
    flags.push({
      code: 'POOL_AGE_UNKNOWN',
      severity: 'info',
      reason: 'Pool creation time was not available',
      evidence: {},
    });
  }

  if (input.topPoolShare != null && input.topPoolShare >= 0.9 && input.poolCount <= 2) {
    score += 15;
    flags.push({
      code: 'CONCENTRATED_LIQUIDITY',
      severity: 'elevated',
      reason: 'A single pool holds at least 90% of observed reserves',
      evidence: { topPoolShare: input.topPoolShare, poolCount: input.poolCount },
    });
  }

  if (input.volumeH24Usd != null && input.totalReserveUsd != null && input.totalReserveUsd > 0) {
    const turnover = input.volumeH24Usd / input.totalReserveUsd;
    if (turnover > 20) {
      score += 8;
      flags.push({
        code: 'HIGH_TURNOVER',
        severity: 'watch',
        reason: '24h volume is more than 20x observed reserves',
        evidence: { turnover, volumeH24Usd: input.volumeH24Usd, totalReserveUsd: input.totalReserveUsd },
      });
    }
  }

  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  let verdict: RiskVerdict;
  if (clamped >= 60) verdict = 'HIGH_CONCERN';
  else if (clamped >= 30) verdict = 'ELEVATED';
  else verdict = 'LOW_CONCERN';

  return { score: clamped, flags, verdict };
}

function extractPools(onchain: JsonValue): Array<Record<string, unknown>> {
  const root = asRecord(onchain);
  const included = Array.isArray(root?.included) ? root.included : [];
  const pools: Array<Record<string, unknown>> = [];
  for (const item of included) {
    const row = asRecord(item);
    if (!row || row.type !== 'pool') continue;
    const attrs = asRecord(row.attributes) ?? {};
    pools.push(attrs);
  }
  return pools;
}

/**
 * Pre-swap observational risk check. Returns a structured verdict with reasons.
 * Never labels anything "safe" and never promises outcomes.
 */
export async function runPreswapRiskCheck(
  client: CoinGeckoClient,
  input: PreswapRiskInput,
  nowMs = Date.now(),
): Promise<Record<string, unknown>> {
  let contractAddress = input.contractAddress?.trim() || '';
  let resolutionNote: string | null = null;
  let resolvedCoinId = input.coinId?.trim() || null;
  if (!contractAddress) {
    const { resolveSolanaMint } = await import('../resolve.ts');
    const resolved = await resolveSolanaMint(client, { coinId: input.coinId });
    contractAddress = resolved.contractAddress || '';
    resolvedCoinId = resolved.coinId || resolvedCoinId;
    resolutionNote = resolved.note;
    if (!contractAddress) {
      throw new CoinGeckoError(
        'CONFIG_ERROR',
        resolved.note || 'Could not resolve coinId to a Solana mint for pre-swap risk',
      );
    }
  }
  if (!SOLANA_ADDRESS_RE.test(contractAddress)) {
    throw new CoinGeckoError('CONFIG_ERROR', 'contractAddress must be a base58 Solana mint');
  }
  const network = input.network || 'solana';
  const notionalUsd = num(input.notionalUsd);

  let onchain: JsonValue;
  try {
    onchain = await client.onchainToken(network, contractAddress, true);
  } catch (error) {
    if (error instanceof CoinGeckoError && (error.code === 'NOT_FOUND' || error.code === 'HTTP_ERROR')) {
      return withDisclosure({
        kind: 'preswap_risk_check',
        observedAt: new Date(nowMs).toISOString(),
        query: { contractAddress, network, coinId: resolvedCoinId, notionalUsd },
        resolutionNote,
        verdict: 'INSUFFICIENT_DATA' satisfies RiskVerdict,
        score: 100,
        flags: [
          {
            code: 'ONCHAIN_UNAVAILABLE',
            severity: 'high',
            reason: 'CoinGecko onchain token data was not available for this mint',
            evidence: { errorCode: error.code },
          },
        ],
        metrics: null,
        notes: [
          'INSUFFICIENT_DATA is not clearance to trade.',
          'This check does not execute swaps and does not replace wallet or venue risk controls.',
        ],
      });
    }
    throw error;
  }

  const attrs = asRecord(asRecord(asRecord(onchain)?.data)?.attributes) ?? {};
  const pools = extractPools(onchain);
  const reserves = pools
    .map((pool) => num(pool.reserve_in_usd))
    .filter((value): value is number => value != null && value >= 0);
  const totalReserveUsd = num(attrs.total_reserve_in_usd) ?? (reserves.length ? reserves.reduce((a, b) => a + b, 0) : null);
  const topReserve = reserves.length ? Math.max(...reserves) : null;
  const topPoolShare =
    topReserve != null && totalReserveUsd != null && totalReserveUsd > 0 ? topReserve / totalReserveUsd : null;
  const ages = pools.map((pool) => poolAgeHours(pool.pool_created_at, nowMs)).filter((v): v is number => v != null);
  const newestPoolAgeHours = ages.length ? Math.min(...ages) : null;
  const changeH24 = num(asRecord(pools[0]?.price_change_percentage)?.h24);
  const changeH1 = num(asRecord(pools[0]?.price_change_percentage)?.h1);
  const volumeH24Usd = num(asRecord(attrs.volume_usd)?.h24) ?? num(asRecord(pools[0]?.volume_usd)?.h24);

  let marketChange24: number | null = null;
  const onchainCoinId =
    typeof attrs.coingecko_coin_id === 'string' && attrs.coingecko_coin_id.trim()
      ? attrs.coingecko_coin_id.trim()
      : null;
  const requestedCoinId = resolvedCoinId || input.coinId?.trim() || null;
  const gaps: string[] = [];
  // Mint identity wins: never enrich with a markets row for a different coin id.
  let coinId = onchainCoinId || requestedCoinId || '';
  if (requestedCoinId && onchainCoinId && requestedCoinId !== onchainCoinId) {
    gaps.push(
      `ignored coinId ${requestedCoinId}: onchain mint maps to ${onchainCoinId} (refusing mixed-token risk row)`,
    );
    coinId = onchainCoinId;
  }
  if (coinId) {
    try {
      const markets = await client.coinMarkets({ ids: [coinId], perPage: 1 });
      const row = asRecord(markets[0]);
      if (row && typeof row.id === 'string' && row.id !== coinId) {
        gaps.push(`ignored markets row id ${row.id} (wanted ${coinId})`);
      } else {
        marketChange24 = num(row?.price_change_percentage_24h);
      }
    } catch {
      // optional enrichment
    }
  }

  // Keep the signed pool/market move for citations; abs is scoring-only.
  const changeH24Pct = changeH24 ?? marketChange24;
  const changeH1Pct = changeH1;
  const absChangeH24Pct = changeH24Pct != null ? Math.abs(changeH24Pct) : null;
  const absChangeH1Pct = changeH1Pct != null ? Math.abs(changeH1Pct) : null;

  const scored = scorePreswapRisk({
    totalReserveUsd,
    volumeH24Usd,
    absChangeH24Pct,
    absChangeH1Pct,
    poolAgeHours: newestPoolAgeHours,
    topPoolShare,
    poolCount: pools.length,
    notionalUsd,
  });

  return withDisclosure({
    kind: 'preswap_risk_check',
    observedAt: new Date(nowMs).toISOString(),
    query: {
      contractAddress,
      network,
      coinId: coinId || null,
      requestedCoinId,
      notionalUsd,
    },
    resolutionNote,
    identity: {
      id: coinId || null,
      symbol: typeof attrs.symbol === 'string' ? attrs.symbol : null,
      name: typeof attrs.name === 'string' ? attrs.name : null,
      priceUsd: num(attrs.price_usd),
    },
    verdict: scored.verdict,
    score: scored.score,
    flags: scored.flags,
    metrics: {
      totalReserveUsd,
      volumeH24Usd,
      changeH24Pct,
      changeH1Pct,
      absChangeH24Pct,
      absChangeH1Pct,
      newestPoolAgeHours,
      topPoolShare,
      poolCount: pools.length,
    },
    ...(gaps.length ? { gaps } : {}),
    notes: [
      'Verdict language describes observational concern levels only. It is not a clearance to trade.',
      'This check does not approve, quote, or execute a swap.',
      'Combine with Falcon onchain tools and human review before any signed transaction.',
    ],
  });
}
