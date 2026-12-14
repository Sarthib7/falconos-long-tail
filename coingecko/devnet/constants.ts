/** Devnet-only constants for the Coingecko risk-gated transfer harness. */

/** Solana Devnet genesis hash (hard refuse anything else). */
/** Same canonical Devnet genesis as mesh/kamino-wire.mjs and web skills. */
export const DEVNET_GENESIS_HASH = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';

/** Official Solana Devnet USDC mint. */
export const DEVNET_USDC_MINT = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';

/** Hard cap: never transfer more than 5 USDC (6 decimals → 5_000_000 base units). */
export const MAX_USDC_AMOUNT = 5;
export const USDC_DECIMALS = 6;
export const MAX_USDC_BASE_UNITS = 5_000_000n;

export const DEFAULT_DEVNET_RPC = 'https://api.devnet.solana.com';

export function explorerTxUrl(signature: string, cluster: 'devnet' = 'devnet'): string {
  return `https://explorer.solana.com/tx/${signature}?cluster=${cluster}`;
}
