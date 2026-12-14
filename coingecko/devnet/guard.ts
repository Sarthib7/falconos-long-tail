/**
 * Hard Devnet network guard — refuse any non-devnet genesis hash.
 */
import { DEVNET_GENESIS_HASH } from './constants.ts';

export interface GenesisProvider {
  getGenesisHash(): Promise<string>;
}

export class DevnetGuardError extends Error {
  readonly code = 'NOT_DEVNET';
  constructor(message: string) {
    super(message);
    this.name = 'DevnetGuardError';
  }
}

/** Refuse unless the RPC genesis hash exactly matches Solana Devnet. */
export async function assertDevnetGenesis(provider: GenesisProvider): Promise<string> {
  const hash = String(await provider.getGenesisHash()).trim();
  if (hash !== DEVNET_GENESIS_HASH) {
    throw new DevnetGuardError(
      `Refusing transfer: RPC genesis hash is not Solana Devnet (got ${hash.slice(0, 12)}…, expected Devnet). Never use mainnet.`,
    );
  }
  return hash;
}
