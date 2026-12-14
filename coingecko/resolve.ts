/**
 * Resolve a CoinGecko coin id or ticker symbol to a Solana mint address.
 * Prefers platforms.solana from coin detail; falls back to search + highest market cap.
 */
import type { CoinGeckoClient, JsonValue } from './client.ts';
import { CoinGeckoError } from './errors.ts';

const SOLANA_ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** Well-known Solana mints for fixture/offline resolution (no live API). */
export const FIXTURE_SOLANA_MINTS: Record<string, string> = {
  solana: 'So11111111111111111111111111111111111111112',
  bonk: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
  dogwifcoin: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm',
  'jupiter-exchange-solana': 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
  raydium: '4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R',
  orca: 'orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektPh',
  'pyth-network': 'HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3',
  'jito-governance-token': 'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn',
};

export interface MintResolution {
  coinId: string | null;
  symbol: string | null;
  name: string | null;
  contractAddress: string | null;
  ambiguous: boolean;
  candidates: Array<{ coinId: string; symbol: string | null; marketCapUsd: number | null }>;
  note: string | null;
  source: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function numberOrNull(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return null;
}

function platformsSolana(detail: Record<string, unknown> | null): string | null {
  if (!detail) return null;
  const platforms = asRecord(detail.platforms);
  const address = stringOrNull(platforms?.solana);
  return address && SOLANA_ADDRESS_RE.test(address) ? address : null;
}

/** Offline / fixture mint resolution. */
export function resolveMintFixture(query: {
  coinId?: string;
  symbol?: string;
}): MintResolution {
  const coinId = query.coinId?.trim().toLowerCase() || null;
  const symbol = query.symbol?.trim().toLowerCase() || null;
  const key = coinId || symbol;
  if (!key) {
    return {
      coinId: null,
      symbol: null,
      name: null,
      contractAddress: null,
      ambiguous: false,
      candidates: [],
      note: 'No coin id or symbol provided for mint resolution.',
      source: 'fixture',
    };
  }
  // Map short symbols onto known coin ids.
  const mappedId =
    coinId ||
    (symbol === 'jup'
      ? 'jupiter-exchange-solana'
      : symbol === 'wif'
        ? 'dogwifcoin'
        : symbol === 'sol'
          ? 'solana'
          : symbol);
  const mint = mappedId ? FIXTURE_SOLANA_MINTS[mappedId] ?? null : null;
  return {
    coinId: mappedId,
    symbol: symbol || mappedId,
    name: mappedId,
    contractAddress: mint,
    ambiguous: false,
    candidates: mint
      ? [{ coinId: mappedId!, symbol, marketCapUsd: null }]
      : [],
    note: mint
      ? `Resolved ${mappedId} to Solana mint via fixture table.`
      : `No fixture Solana mint for ${mappedId}.`,
    source: 'fixture',
  };
}

/**
 * Live resolution: coinById platforms.solana, else search and pick highest market cap on Solana.
 */
export async function resolveSolanaMint(
  client: CoinGeckoClient | null,
  query: { coinId?: string; symbol?: string },
  options: { offline?: boolean } = {},
): Promise<MintResolution> {
  if (options.offline || !client) {
    return resolveMintFixture(query);
  }

  const coinId = query.coinId?.trim() || '';
  const symbol = query.symbol?.trim() || '';

  if (coinId) {
    try {
      const detail = asRecord(await client.coinById(coinId));
      const mint = platformsSolana(detail);
      return {
        coinId: stringOrNull(detail?.id) || coinId,
        symbol: stringOrNull(detail?.symbol),
        name: stringOrNull(detail?.name),
        contractAddress: mint,
        ambiguous: false,
        candidates: mint
          ? [
              {
                coinId: stringOrNull(detail?.id) || coinId,
                symbol: stringOrNull(detail?.symbol),
                marketCapUsd: numberOrNull(asRecord(detail?.market_data)?.market_cap)
                  ? null
                  : numberOrNull(asRecord(asRecord(detail?.market_data)?.market_cap)?.usd),
              },
            ]
          : [],
        note: mint
          ? `Resolved coin id ${coinId} via GET /coins/{id} platforms.solana.`
          : `Coin id ${coinId} has no platforms.solana contract on Coingecko.`,
        source: 'coins/{id}',
      };
    } catch (error) {
      if (!(error instanceof CoinGeckoError && error.code === 'NOT_FOUND')) throw error;
    }
  }

  const searchTerm = symbol || coinId;
  if (!searchTerm) {
    return resolveMintFixture(query);
  }

  // Search endpoint when available; otherwise markets filter by symbol heuristics.
  let searchPayload: JsonValue | null = null;
  try {
    searchPayload = await client.getJson(`/search?query=${encodeURIComponent(searchTerm)}`);
  } catch {
    searchPayload = null;
  }

  const coins = Array.isArray(asRecord(searchPayload)?.coins) ? (asRecord(searchPayload)!.coins as unknown[]) : [];
  const candidates: MintResolution['candidates'] = [];
  for (const item of coins.slice(0, 8)) {
    const row = asRecord(item);
    if (!row) continue;
    const id = stringOrNull(row.id);
    if (!id) continue;
    candidates.push({
      coinId: id,
      symbol: stringOrNull(row.symbol),
      marketCapUsd: numberOrNull(row.market_cap_rank) != null ? null : numberOrNull(row.market_cap),
    });
  }

  // Enrich with platforms.solana + market cap; pick highest cap that has a Solana mint.
  const enriched: Array<MintResolution['candidates'][number] & { mint: string | null; name: string | null }> = [];
  for (const candidate of candidates.slice(0, 5)) {
    try {
      const detail = asRecord(await client.coinById(candidate.coinId));
      const mint = platformsSolana(detail);
      const cap =
        numberOrNull(asRecord(asRecord(detail?.market_data)?.market_cap)?.usd) ??
        candidate.marketCapUsd;
      enriched.push({
        coinId: candidate.coinId,
        symbol: stringOrNull(detail?.symbol) || candidate.symbol,
        marketCapUsd: cap,
        mint,
        name: stringOrNull(detail?.name),
      });
    } catch {
      enriched.push({ ...candidate, mint: null, name: null });
    }
  }

  const withMint = enriched.filter((row) => row.mint);
  withMint.sort((a, b) => (b.marketCapUsd ?? -1) - (a.marketCapUsd ?? -1));
  const best = withMint[0];
  if (!best?.mint) {
    return {
      coinId: coinId || null,
      symbol: symbol || null,
      name: null,
      contractAddress: null,
      ambiguous: candidates.length > 1,
      candidates,
      note: `Could not resolve ${searchTerm} to a Solana mint.`,
      source: 'search',
    };
  }

  const ambiguous = withMint.length > 1;
  return {
    coinId: best.coinId,
    symbol: best.symbol,
    name: best.name,
    contractAddress: best.mint,
    ambiguous,
    candidates: withMint.map(({ coinId: id, symbol: sym, marketCapUsd }) => ({
      coinId: id,
      symbol: sym,
      marketCapUsd,
    })),
    note: ambiguous
      ? `Multiple Solana listings matched ${searchTerm}; selected highest market-cap coin id ${best.coinId}.`
      : `Resolved ${searchTerm} to ${best.coinId} mint via search + platforms.solana.`,
    source: 'search+coins/{id}',
  };
}
