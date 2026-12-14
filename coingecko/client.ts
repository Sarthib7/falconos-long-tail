import { TtlCache } from './cache.ts';
import { type CoinGeckoConfig, loadCoinGeckoConfig } from './config.ts';
import { CoinGeckoError, redactSecrets } from './errors.ts';

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export interface CoinGeckoClientOptions {
  config?: CoinGeckoConfig;
  fetchImpl?: typeof fetch;
  cache?: TtlCache;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export interface SimplePriceParams {
  ids: string[];
  vsCurrencies?: string[];
  includeMarketCap?: boolean;
  include24hrVol?: boolean;
  include24hrChange?: boolean;
  includeLastUpdatedAt?: boolean;
}

export interface CoinMarketsParams {
  vsCurrency?: string;
  ids?: string[];
  category?: string;
  order?: string;
  perPage?: number;
  page?: number;
  sparkline?: boolean;
  priceChangePercentage?: string;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function queryString(params: Record<string, string | number | boolean | undefined | null>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

export class CoinGeckoClient {
  readonly config: CoinGeckoConfig;
  private readonly fetchImpl: typeof fetch;
  private readonly cache: TtlCache;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private nextAllowedAt = 0;

  constructor(options: CoinGeckoClientOptions = {}) {
    this.config = options.config ?? loadCoinGeckoConfig();
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.cache = options.cache ?? new TtlCache();
    this.sleep = options.sleep ?? defaultSleep;
    this.now = options.now ?? Date.now;
  }

  /** GET /simple/price */
  simplePrice(params: SimplePriceParams): Promise<Record<string, Record<string, number>>> {
    if (!params.ids.length) {
      throw new CoinGeckoError('CONFIG_ERROR', 'simplePrice requires at least one id');
    }
    return this.getJson(
      `/simple/price${queryString({
        ids: params.ids.join(','),
        vs_currencies: (params.vsCurrencies ?? ['usd']).join(','),
        include_market_cap: params.includeMarketCap ?? true,
        include_24hr_vol: params.include24hrVol ?? true,
        include_24hr_change: params.include24hrChange ?? true,
        include_last_updated_at: params.includeLastUpdatedAt ?? true,
      })}`,
    );
  }

  /** GET /coins/markets */
  coinMarkets(params: CoinMarketsParams = {}): Promise<JsonValue[]> {
    return this.getJson(
      `/coins/markets${queryString({
        vs_currency: params.vsCurrency ?? 'usd',
        ids: params.ids?.join(','),
        category: params.category,
        order: params.order ?? 'market_cap_desc',
        per_page: params.perPage ?? 50,
        page: params.page ?? 1,
        sparkline: params.sparkline ?? false,
        price_change_percentage: params.priceChangePercentage ?? '1h,24h,7d',
      })}`,
    );
  }

  /** GET /coins/{id} */
  coinById(id: string, localization = false): Promise<JsonValue> {
    if (!id.trim()) throw new CoinGeckoError('CONFIG_ERROR', 'coin id is required');
    return this.getJson(
      `/coins/${encodeURIComponent(id)}${queryString({
        localization,
        tickers: false,
        market_data: true,
        community_data: false,
        developer_data: false,
      })}`,
    );
  }

  /** GET /coins/{platform}/contract/{address} — Solana platform id is "solana". */
  coinByContract(platform: string, contractAddress: string): Promise<JsonValue> {
    if (!platform.trim() || !contractAddress.trim()) {
      throw new CoinGeckoError('CONFIG_ERROR', 'platform and contractAddress are required');
    }
    return this.getJson(
      `/coins/${encodeURIComponent(platform)}/contract/${encodeURIComponent(contractAddress)}`,
    );
  }

  /**
   * GET /onchain/simple/networks/{network}/token_price/{addresses}
   * Preferred for Solana mint price + 24h change.
   */
  onchainTokenPrice(
    network: string,
    addresses: string[],
    options: { include24hrPriceChange?: boolean; includeMarketCap?: boolean } = {},
  ): Promise<JsonValue> {
    if (!network.trim() || !addresses.length) {
      throw new CoinGeckoError('CONFIG_ERROR', 'network and at least one address are required');
    }
    const joined = addresses.map((address) => address.trim()).filter(Boolean).join(',');
    return this.getJson(
      `/onchain/simple/networks/${encodeURIComponent(network)}/token_price/${encodeURIComponent(joined)}${queryString({
        include_24hr_price_change: options.include24hrPriceChange ?? true,
        include_market_cap: options.includeMarketCap ?? true,
      })}`,
    );
  }

  /** GET /onchain/networks/{network}/tokens/{address}?include=top_pools */
  onchainToken(network: string, address: string, includeTopPools = true): Promise<JsonValue> {
    if (!network.trim() || !address.trim()) {
      throw new CoinGeckoError('CONFIG_ERROR', 'network and address are required');
    }
    return this.getJson(
      `/onchain/networks/${encodeURIComponent(network)}/tokens/${encodeURIComponent(address)}${queryString({
        include: includeTopPools ? 'top_pools' : undefined,
        include_composition: includeTopPools ? true : undefined,
      })}`,
    );
  }

  /** GET /onchain/networks/{network}/tokens/{address}/pools */
  onchainTokenPools(network: string, address: string, page = 1): Promise<JsonValue> {
    return this.getJson(
      `/onchain/networks/${encodeURIComponent(network)}/tokens/${encodeURIComponent(address)}/pools${queryString({
        page,
      })}`,
    );
  }

  /** GET /onchain/networks/{network}/tokens/{address}/info */
  onchainTokenInfo(network: string, address: string): Promise<JsonValue> {
    if (!network.trim() || !address.trim()) {
      throw new CoinGeckoError('CONFIG_ERROR', 'network and address are required');
    }
    return this.getJson(
      `/onchain/networks/${encodeURIComponent(network)}/tokens/${encodeURIComponent(address)}/info`,
    );
  }

  /** GET /search/trending */
  trending(): Promise<JsonValue> {
    return this.getJson('/search/trending');
  }

  /** GET /rwas/list?asset_type=stock — tokenized stocks / RWAs when exposed. */
  tokenizedStocksList(): Promise<JsonValue> {
    return this.getJson(`/rwas/list${queryString({ asset_type: 'stock' })}`);
  }

  /** GET /rwas/markets filtered to stocks when available. */
  tokenizedStocksMarkets(perPage = 25, page = 1): Promise<JsonValue> {
    return this.getJson(
      `/rwas/markets${queryString({
        asset_type: 'stock',
        per_page: perPage,
        page,
        price_change_percentage: '24h,7d',
      })}`,
    );
  }

  /** GET /rwas/{id} with tokenized market data. */
  tokenizedStockById(id: string): Promise<JsonValue> {
    if (!id.trim()) throw new CoinGeckoError('CONFIG_ERROR', 'rwa id is required');
    return this.getJson(
      `/rwas/${encodeURIComponent(id)}${queryString({
        tokens: true,
        tokenized_market_data: true,
      })}`,
    );
  }

  async getJson<T = JsonValue>(pathWithQuery: string): Promise<T> {
    const cacheKey = `${this.config.baseUrl}${pathWithQuery}`;
    const cached = this.cache.get<T>(cacheKey, this.now());
    if (cached !== undefined) return cached;

    await this.throttle();

    let lastError: CoinGeckoError | null = null;
    for (let attempt = 0; attempt <= this.config.maxRetries; attempt += 1) {
      try {
        const value = await this.requestOnce<T>(pathWithQuery);
        this.cache.set(cacheKey, value, this.config.cacheTtlMs, this.now());
        return value;
      } catch (error) {
        const cgError =
          error instanceof CoinGeckoError
            ? error
            : new CoinGeckoError('NETWORK_ERROR', redactSecrets(String(error)), { cause: error });
        lastError = cgError;
        if (cgError.code !== 'RATE_LIMITED' && cgError.code !== 'TIMEOUT' && cgError.status !== 503) {
          throw cgError;
        }
        if (attempt >= this.config.maxRetries) break;
        const backoff =
          cgError.retryAfterSeconds != null
            ? cgError.retryAfterSeconds * 1000
            : Math.min(8_000, 500 * 2 ** attempt);
        await this.sleep(backoff);
      }
    }
    throw lastError ?? new CoinGeckoError('NETWORK_ERROR', 'CoinGecko request failed');
  }

  private async throttle(): Promise<void> {
    const wait = this.nextAllowedAt - this.now();
    if (wait > 0) await this.sleep(wait);
    this.nextAllowedAt = this.now() + this.config.minIntervalMs;
  }

  private async requestOnce<T>(pathWithQuery: string): Promise<T> {
    const url = `${this.config.baseUrl}${pathWithQuery}`;
    const headers: Record<string, string> = { accept: 'application/json' };
    if (this.config.apiKey && this.config.authHeader) {
      headers[this.config.authHeader] = this.config.apiKey;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.timeoutMs);
    let response: Response;
    try {
      response = await this.fetchImpl(url, { headers, signal: controller.signal });
    } catch (error) {
      const aborted =
        (error instanceof Error && error.name === 'AbortError') ||
        (typeof error === 'object' && error !== null && 'name' in error && (error as { name: string }).name === 'AbortError');
      if (aborted) {
        throw new CoinGeckoError('TIMEOUT', `CoinGecko request timed out after ${this.config.timeoutMs}ms`);
      }
      throw new CoinGeckoError('NETWORK_ERROR', redactSecrets(`CoinGecko network error: ${String(error)}`), {
        cause: error,
      });
    } finally {
      clearTimeout(timer);
    }

    if (response.status === 429) {
      const retryAfter = Number(response.headers.get('retry-after') || '');
      throw new CoinGeckoError('RATE_LIMITED', 'CoinGecko rate limit reached', {
        status: 429,
        retryAfterSeconds: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 2,
      });
    }

    if (response.status === 404) {
      throw new CoinGeckoError('NOT_FOUND', 'CoinGecko resource not found', { status: 404 });
    }

    if (!response.ok) {
      let detail = '';
      try {
        detail = redactSecrets((await response.text()).slice(0, 240));
      } catch {
        detail = '';
      }
      throw new CoinGeckoError(
        'HTTP_ERROR',
        redactSecrets(`CoinGecko HTTP ${response.status}${detail ? `: ${detail}` : ''}`),
        { status: response.status },
      );
    }

    let body: unknown;
    try {
      body = await response.json();
    } catch (error) {
      throw new CoinGeckoError('INVALID_RESPONSE', 'CoinGecko returned non-JSON body', {
        status: response.status,
        cause: error,
      });
    }
    return body as T;
  }
}

export function createCoinGeckoClient(options?: CoinGeckoClientOptions): CoinGeckoClient {
  return new CoinGeckoClient(options);
}
