import { withDisclosure } from '../attribution.ts';
import { CoinGeckoClient } from '../client.ts';
import { CoinGeckoError } from '../errors.ts';

export interface WatchlistItem {
  coinId?: string;
  contractAddress?: string;
  /** Optional baseline price for move %; when omitted, uses Coingecko 24h change. */
  baselinePriceUsd?: number;
  /** Optional baseline liquidity (USD) for drop detection. */
  baselineLiquidityUsd?: number;
}

export interface WatchlistMonitorInput {
  items: WatchlistItem[];
  priceMovePctThreshold?: number;
  liquidityDropPctThreshold?: number;
  network?: string;
}

export type AlertKind = 'price_move' | 'liquidity_drop' | 'data_gap';

export interface WatchAlert {
  kind: AlertKind;
  severity: 'info' | 'watch' | 'elevated';
  coinId: string | null;
  contractAddress: string | null;
  message: string;
  observed: Record<string, unknown>;
}

function fin(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function num(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * Compare watchlist items against price-move and liquidity-drop thresholds.
 * Solana mints prefer onchain token_price + token reserves; coin ids use coins/markets.
 */
export async function runWatchlistMonitor(
  client: CoinGeckoClient,
  input: WatchlistMonitorInput,
): Promise<Record<string, unknown>> {
  if (!Array.isArray(input.items) || input.items.length === 0) {
    throw new CoinGeckoError('CONFIG_ERROR', 'watchlist items are required');
  }
  if (input.items.length > 25) {
    throw new CoinGeckoError('CONFIG_ERROR', 'watchlist supports at most 25 items');
  }

  const priceThreshold = fin(input.priceMovePctThreshold) ? Math.abs(input.priceMovePctThreshold) : 5;
  const liquidityThreshold = fin(input.liquidityDropPctThreshold)
    ? Math.abs(input.liquidityDropPctThreshold)
    : 20;
  const network = input.network || 'solana';

  const coinIds = [
    ...new Set(input.items.map((item) => item.coinId?.trim()).filter((id): id is string => Boolean(id))),
  ];
  const marketsById = new Map<string, Record<string, unknown>>();
  if (coinIds.length) {
    const markets = await client.coinMarkets({ ids: coinIds, perPage: Math.min(250, coinIds.length) });
    for (const row of markets) {
      if (row && typeof row === 'object' && !Array.isArray(row) && typeof row.id === 'string') {
        marketsById.set(row.id, row as Record<string, unknown>);
      }
    }
  }

  const mintAddresses = [
    ...new Set(
      input.items
        .map((item) => item.contractAddress?.trim())
        .filter((address): address is string => Boolean(address)),
    ),
  ];
  const onchainPriceByMint = new Map<string, { priceUsd: number | null; changeH24Pct: number | null }>();
  if (mintAddresses.length) {
    try {
      const payload = await client.onchainTokenPrice(network, mintAddresses, {
        include24hrPriceChange: true,
      });
      const root = payload && typeof payload === 'object' && !Array.isArray(payload) ? (payload as Record<string, unknown>) : null;
      const data = (root?.data && typeof root.data === 'object' ? root.data : root) as Record<string, unknown> | null;
      const attrs = (data?.attributes && typeof data.attributes === 'object'
        ? data.attributes
        : data) as Record<string, unknown> | null;
      const prices = (attrs?.token_prices && typeof attrs.token_prices === 'object'
        ? attrs.token_prices
        : null) as Record<string, unknown> | null;
      const changes = (attrs?.h24_price_change_percentage && typeof attrs.h24_price_change_percentage === 'object'
        ? attrs.h24_price_change_percentage
        : null) as Record<string, unknown> | null;
      for (const address of mintAddresses) {
        const key =
          (prices && (Object.keys(prices).find((k) => k === address || k.toLowerCase() === address.toLowerCase()) || null)) ||
          null;
        onchainPriceByMint.set(address, {
          priceUsd: key ? num(prices?.[key]) : null,
          changeH24Pct: key ? num(changes?.[key]) : null,
        });
      }
    } catch {
      // Per-item path below records data gaps.
    }
  }

  const alerts: WatchAlert[] = [];
  const observations: Array<Record<string, unknown>> = [];

  for (const item of input.items) {
    let coinId = item.coinId?.trim() || null;
    const contractAddress = item.contractAddress?.trim() || null;
    const market = coinId ? marketsById.get(coinId) : undefined;
    // When a mint is present, onchain data wins — never keep a mismatched markets row.
    let priceUsd: number | null = contractAddress
      ? null
      : fin(market?.current_price)
        ? market.current_price
        : null;
    let change24h: number | null = contractAddress
      ? null
      : fin(market?.price_change_percentage_24h)
        ? market.price_change_percentage_24h
        : null;
    let liquidityUsd: number | null = null;
    const gaps: string[] = [];

    if (contractAddress) {
      const simple = onchainPriceByMint.get(contractAddress);
      if (simple) {
        priceUsd = simple.priceUsd;
        change24h = simple.changeH24Pct;
      }
      try {
        const onchain = await client.onchainToken(network, contractAddress, true);
        const attrs =
          onchain && typeof onchain === 'object' && !Array.isArray(onchain)
            ? (onchain as { data?: { attributes?: Record<string, unknown> } }).data?.attributes
            : undefined;
        if (attrs) {
          const onchainPrice = num(attrs.price_usd);
          if (onchainPrice != null) priceUsd = onchainPrice;
          liquidityUsd = num(attrs.total_reserve_in_usd);
          const onchainCoinId =
            typeof attrs.coingecko_coin_id === 'string' && attrs.coingecko_coin_id.trim()
              ? attrs.coingecko_coin_id.trim()
              : null;
          if (coinId && onchainCoinId && coinId !== onchainCoinId) {
            gaps.push(
              `ignored coinId ${coinId}: onchain mint maps to ${onchainCoinId} (refusing mixed-token watch row)`,
            );
            coinId = onchainCoinId;
          } else if (onchainCoinId) {
            coinId = onchainCoinId;
          }
        }
      } catch (error) {
        alerts.push({
          kind: 'data_gap',
          severity: 'info',
          coinId,
          contractAddress,
          message: 'Onchain liquidity observation unavailable',
          observed: {
            errorCode: error instanceof CoinGeckoError ? error.code : 'UNKNOWN',
          },
        });
      }
      for (const gap of gaps) {
        alerts.push({
          kind: 'data_gap',
          severity: 'info',
          coinId,
          contractAddress,
          message: gap,
          observed: {},
        });
      }
    }

    if (priceUsd == null && change24h == null && liquidityUsd == null) {
      alerts.push({
        kind: 'data_gap',
        severity: 'watch',
        coinId,
        contractAddress,
        message: 'No price or liquidity observation available',
        observed: {},
      });
      observations.push({ coinId, contractAddress, status: 'NO_DATA' });
      continue;
    }

    let movePct: number | null = change24h;
    if (fin(item.baselinePriceUsd) && fin(priceUsd) && item.baselinePriceUsd > 0) {
      movePct = ((priceUsd - item.baselinePriceUsd) / item.baselinePriceUsd) * 100;
    }

    if (fin(movePct) && Math.abs(movePct) >= priceThreshold) {
      alerts.push({
        kind: 'price_move',
        severity: Math.abs(movePct) >= priceThreshold * 2 ? 'elevated' : 'watch',
        coinId,
        contractAddress,
        message: `Observed price move of ${movePct.toFixed(2)}% exceeds ${priceThreshold}% threshold`,
        observed: { movePct, priceUsd, thresholdPct: priceThreshold },
      });
    }

    if (fin(item.baselineLiquidityUsd) && fin(liquidityUsd) && item.baselineLiquidityUsd > 0) {
      const dropPct = ((item.baselineLiquidityUsd - liquidityUsd) / item.baselineLiquidityUsd) * 100;
      if (dropPct >= liquidityThreshold) {
        alerts.push({
          kind: 'liquidity_drop',
          severity: dropPct >= liquidityThreshold * 2 ? 'elevated' : 'watch',
          coinId,
          contractAddress,
          message: `Observed liquidity drop of ${dropPct.toFixed(2)}% exceeds ${liquidityThreshold}% threshold`,
          observed: {
            dropPct,
            liquidityUsd,
            baselineLiquidityUsd: item.baselineLiquidityUsd,
            thresholdPct: liquidityThreshold,
          },
        });
      }
    }

    observations.push({
      coinId,
      contractAddress,
      status: 'OBSERVED',
      priceUsd,
      change24hPct: change24h,
      liquidityUsd,
      movePct,
      ...(gaps.length ? { gaps } : {}),
    });
  }

  return withDisclosure({
    kind: 'watchlist_monitor',
    observedAt: new Date().toISOString(),
    thresholds: {
      priceMovePct: priceThreshold,
      liquidityDropPct: liquidityThreshold,
    },
    alertCount: alerts.length,
    alerts,
    observations,
    notes: [
      'Alerts are threshold observations only. They are not buy/sell signals.',
      'Liquidity baselines must be supplied by the caller; Falcon does not invent them.',
    ],
  });
}
