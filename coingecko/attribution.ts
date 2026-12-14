/** Shared disclosure text for every Coingecko-backed response. */

export const COINGECKO_ATTRIBUTION = 'Data by Coingecko API';
export const COINGECKO_API_URL = 'https://www.coingecko.com/en/api';
export const NOT_FINANCIAL_ADVICE =
  'Not financial advice. Market data can be incomplete, delayed, or wrong. FalconOS does not recommend buys, sells, or holding any asset.';

/** Prefixed on every offline/fixture ask answer so judges never confuse fixtures with live data. */
export const FIXTURE_DATA_BANNER =
  '> **Demo fixture data, not live CoinGecko data. Numbers are illustrative.**';

/** Replaces the live CoinGecko attribution line on fixture answers. */
export const FIXTURE_ATTRIBUTION =
  'Fixture shapes modelled on the CoinGecko API. Not live data.';

export function withDisclosure<T extends Record<string, unknown>>(payload: T): T & {
  attribution: string;
  attributionUrl: string;
  disclaimer: string;
} {
  return {
    ...payload,
    attribution: COINGECKO_ATTRIBUTION,
    attributionUrl: COINGECKO_API_URL,
    disclaimer: NOT_FINANCIAL_ADVICE,
  };
}
