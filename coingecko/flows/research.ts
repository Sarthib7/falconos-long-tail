import { withDisclosure } from '../attribution.ts';
import { CoinGeckoClient, type JsonValue } from '../client.ts';
import { CoinGeckoError } from '../errors.ts';

const SOLANA_ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export interface TokenResearchInput {
  /** CoinGecko coin id (e.g. "solana") and/or Solana mint address. */
  coinId?: string;
  contractAddress?: string;
  network?: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

function numberOrNull(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function summarizePools(onchain: JsonValue | null): Array<Record<string, unknown>> {
  const root = asRecord(onchain);
  if (!root) return [];
  const included = Array.isArray(root.included) ? root.included : [];
  const pools: Array<Record<string, unknown>> = [];
  for (const item of included) {
    const row = asRecord(item);
    if (!row || row.type !== 'pool') continue;
    const attrs = asRecord(row.attributes) ?? {};
    pools.push({
      address: stringOrNull(attrs.address),
      name: stringOrNull(attrs.name),
      reserveUsd: stringOrNull(attrs.reserve_in_usd),
      volumeH24Usd: stringOrNull(asRecord(attrs.volume_usd)?.h24),
      createdAt: stringOrNull(attrs.pool_created_at),
      priceChangeH24Pct: stringOrNull(asRecord(attrs.price_change_percentage)?.h24),
    });
  }
  return pools;
}

function extractOnchainSimplePrice(
  payload: JsonValue | null,
  address: string,
): { priceUsd: number | null; changeH24Pct: number | null; marketCapUsd: number | null } {
  const root = asRecord(payload);
  const data = asRecord(root?.data) ?? root;
  if (!data) return { priceUsd: null, changeH24Pct: null, marketCapUsd: null };

  // Shape A: { data: { attributes: { token_prices: { [address]: "1.23" }, ... } } }
  const attrs = asRecord(data.attributes) ?? data;
  const prices = asRecord(attrs.token_prices) ?? asRecord(data.token_prices);
  const changes = asRecord(attrs.h24_price_change_percentage) ?? asRecord(data.h24_price_change_percentage);
  const caps = asRecord(attrs.market_cap_usd) ?? asRecord(data.market_cap_usd);

  const lower = address.toLowerCase();
  const priceKey =
    (prices && (Object.keys(prices).find((key) => key === address || key.toLowerCase() === lower) || Object.keys(prices)[0])) ||
    null;
  return {
    priceUsd: priceKey ? numberOrNull(prices?.[priceKey]) : numberOrNull(attrs.price_usd),
    changeH24Pct: priceKey ? numberOrNull(changes?.[priceKey]) : null,
    marketCapUsd: priceKey ? numberOrNull(caps?.[priceKey]) : null,
  };
}

/**
 * Build a Solana-oriented research report.
 * Prefer onchain token price / token / pools for mints; use coins/markets for majors by id.
 */
export async function runTokenResearch(
  client: CoinGeckoClient,
  input: TokenResearchInput,
): Promise<Record<string, unknown>> {
  const network = (input.network || 'solana').trim() || 'solana';
  let coinId = input.coinId?.trim() || '';
  let contractAddress = input.contractAddress?.trim() || '';
  let resolutionNote: string | null = null;

  if (!coinId && !contractAddress) {
    throw new CoinGeckoError('CONFIG_ERROR', 'Provide coinId and/or contractAddress');
  }
  if (!contractAddress && coinId) {
    const { resolveSolanaMint } = await import('../resolve.ts');
    const resolved = await resolveSolanaMint(client, { coinId });
    if (resolved.contractAddress) {
      contractAddress = resolved.contractAddress;
      coinId = resolved.coinId || coinId;
      resolutionNote = resolved.note;
    } else {
      resolutionNote = resolved.note;
    }
  }
  if (contractAddress && !SOLANA_ADDRESS_RE.test(contractAddress)) {
    throw new CoinGeckoError('CONFIG_ERROR', 'contractAddress must be a base58 Solana mint');
  }

  let coinDetail: JsonValue | null = null;
  let onchain: JsonValue | null = null;
  let onchainInfo: JsonValue | null = null;
  let onchainPrice: JsonValue | null = null;
  const gaps: string[] = [];
  const sourcesUsed: string[] = [];

  if (contractAddress) {
    try {
      onchainPrice = await client.onchainTokenPrice(network, [contractAddress], {
        include24hrPriceChange: true,
        includeMarketCap: true,
      });
      sourcesUsed.push('onchain/simple/token_price');
    } catch (error) {
      if (error instanceof CoinGeckoError && (error.code === 'NOT_FOUND' || error.code === 'HTTP_ERROR')) {
        gaps.push(`onchain token_price unavailable for ${contractAddress}`);
      } else {
        throw error;
      }
    }
    try {
      onchain = await client.onchainToken(network, contractAddress, true);
      sourcesUsed.push('onchain/tokens');
    } catch (error) {
      if (error instanceof CoinGeckoError && (error.code === 'NOT_FOUND' || error.code === 'HTTP_ERROR')) {
        gaps.push(`onchain token data unavailable for ${contractAddress}`);
      } else {
        throw error;
      }
    }
    try {
      onchainInfo = await client.onchainTokenInfo(network, contractAddress);
      sourcesUsed.push('onchain/tokens/info');
    } catch (error) {
      if (error instanceof CoinGeckoError && (error.code === 'NOT_FOUND' || error.code === 'HTTP_ERROR')) {
        gaps.push(`onchain token info unavailable for ${contractAddress}`);
      } else {
        throw error;
      }
    }
  }

  const onchainDataEarly = asRecord(asRecord(onchain)?.data);
  const onchainAttrsEarly = asRecord(onchainDataEarly?.attributes);
  const onchainCoinId = stringOrNull(onchainAttrsEarly?.coingecko_coin_id);
  // When a mint is present, only enrich with coinId if it matches the mint's CoinGecko id.
  const coinIdMatchesMint =
    !contractAddress || !coinId || !onchainCoinId || onchainCoinId === coinId;
  if (coinId && contractAddress && onchainCoinId && onchainCoinId !== coinId) {
    gaps.push(
      `ignored coinId ${coinId}: onchain mint maps to ${onchainCoinId} (refusing mixed-token market rows)`,
    );
  }

  if (coinId && coinIdMatchesMint) {
    try {
      coinDetail = await client.coinById(coinId);
      sourcesUsed.push('coins/{id}');
      // Second-line check when onchain omitted coingecko_coin_id: platforms.solana must match the mint.
      if (contractAddress) {
        const detailPlatforms = asRecord(asRecord(coinDetail)?.platforms);
        const platformMint = stringOrNull(detailPlatforms?.solana);
        if (platformMint && platformMint !== contractAddress) {
          gaps.push(
            `ignored coinId ${coinId}: platforms.solana is ${platformMint}, not the pasted mint (refusing mixed-token market rows)`,
          );
          coinDetail = null;
          const idx = sourcesUsed.lastIndexOf('coins/{id}');
          if (idx >= 0) sourcesUsed.splice(idx, 1);
        }
      }
    } catch (error) {
      if (error instanceof CoinGeckoError && error.code === 'NOT_FOUND') {
        gaps.push(`coinId ${coinId} not found on Coingecko`);
      } else {
        throw error;
      }
    }
  }

  const detail = asRecord(coinDetail);
  const market = asRecord(detail?.market_data);
  const onchainData = onchainDataEarly;
  const onchainAttrs = onchainAttrsEarly;
  const infoAttrs = asRecord(asRecord(asRecord(onchainInfo)?.data)?.attributes) ?? asRecord(asRecord(onchainInfo)?.attributes);
  const simple = contractAddress
    ? extractOnchainSimplePrice(onchainPrice, contractAddress)
    : { priceUsd: null, changeH24Pct: null, marketCapUsd: null };

  // Prefer the mint's onchain coin id when a contract is in play so markets never mix assets.
  const resolvedId = contractAddress
    ? onchainCoinId || (coinIdMatchesMint ? stringOrNull(detail?.id) || coinId || null : null)
    : stringOrNull(detail?.id) || coinId || null;

  let marketsRow: Record<string, unknown> | null = null;
  if (resolvedId) {
    try {
      const markets = await client.coinMarkets({ ids: [resolvedId], perPage: 1 });
      const row = asRecord(markets[0]);
      // Refuse a markets row that belongs to a different coin id.
      if (row && stringOrNull(row.id) && stringOrNull(row.id) !== resolvedId) {
        gaps.push(`ignored markets row id ${String(row.id)} (wanted ${resolvedId})`);
      } else {
        marketsRow = row;
        sourcesUsed.push('coins/markets');
      }
    } catch {
      gaps.push('coin markets row unavailable');
    }
  }

  const pools = summarizePools(onchain);
  const totalReserveUsd =
    stringOrNull(onchainAttrs?.total_reserve_in_usd) ||
    pools.reduce((sum, pool) => {
      const reserve = Number(pool.reserveUsd);
      return Number.isFinite(reserve) ? sum + reserve : sum;
    }, 0) ||
    null;

  return withDisclosure({
    kind: 'token_research_report',
    observedAt: new Date().toISOString(),
    query: { coinId: coinId || null, contractAddress: contractAddress || null, network },
    resolutionNote,
    sourcesUsed,
    identity: {
      id: resolvedId,
      // Never mix identities across sources: when a contract/mint is in play,
      // onchain attrs are that mint's truth; otherwise the coin detail row is.
      symbol:
        (contractAddress ? stringOrNull(onchainAttrs?.symbol) : null) ||
        stringOrNull(detail?.symbol) ||
        stringOrNull(onchainAttrs?.symbol) ||
        stringOrNull(infoAttrs?.symbol),
      name:
        (contractAddress ? stringOrNull(onchainAttrs?.name) : null) ||
        stringOrNull(detail?.name) ||
        stringOrNull(onchainAttrs?.name) ||
        stringOrNull(infoAttrs?.name),
      contractAddress: contractAddress || stringOrNull(onchainAttrs?.address),
      assetPlatformId: stringOrNull(detail?.asset_platform_id) || network,
    },
    market: {
      priceUsd:
        simple.priceUsd ??
        numberOrNull(marketsRow?.current_price) ??
        numberOrNull(asRecord(market?.current_price)?.usd) ??
        numberOrNull(onchainAttrs?.price_usd),
      marketCapUsd:
        simple.marketCapUsd ??
        numberOrNull(marketsRow?.market_cap) ??
        numberOrNull(asRecord(market?.market_cap)?.usd) ??
        numberOrNull(onchainAttrs?.market_cap_usd),
      volumeH24Usd:
        numberOrNull(marketsRow?.total_volume) ??
        numberOrNull(asRecord(market?.total_volume)?.usd) ??
        numberOrNull(asRecord(onchainAttrs?.volume_usd)?.h24),
      changeH24Pct:
        simple.changeH24Pct ??
        numberOrNull(marketsRow?.price_change_percentage_24h) ??
        numberOrNull(asRecord(market?.price_change_percentage_24h_in_currency)?.usd),
      change7dPct: numberOrNull(marketsRow?.price_change_percentage_7d_in_currency),
      marketCapRank: numberOrNull(marketsRow?.market_cap_rank) ?? numberOrNull(detail?.market_cap_rank),
    },
    liquidity: {
      totalReserveUsd:
        typeof totalReserveUsd === 'number'
          ? totalReserveUsd
          : totalReserveUsd != null
            ? Number(totalReserveUsd)
            : null,
      pools,
      poolCount: pools.length,
    },
    onchain: onchainAttrs
      ? {
          decimals: numberOrNull(onchainAttrs.decimals),
          fdvUsd: stringOrNull(onchainAttrs.fdv_usd),
          lastTradeTimestamp: stringOrNull(onchainAttrs.last_trade_timestamp),
        }
      : null,
    gaps,
    notes: [
      'OBSERVED market and pool figures only; not a REVIEW, recommendation, or execution approval.',
      'Solana mints prefer onchain token_price / token / pools; coin ids use coins/markets for majors.',
      'Missing fields stay null. No silent fallback to older snapshots.',
    ],
  });
}
