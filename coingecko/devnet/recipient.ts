/**
 * Persistent Devnet recipient keypair so USDC is not drained into throwaway addresses.
 * Key material is never logged.
 */
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { loadSolanaWeb3 } from './solana-load.ts';

export function defaultRecipientKeypairPath(senderKeypairPath: string): string {
  const dir = dirname(senderKeypairPath);
  const base = basename(senderKeypairPath);
  const stem = base.replace(/\.json$/i, '');
  return join(dir, `${stem}.recipient.json`);
}

export function resolveRecipientKeypairPath(
  senderKeypairPath: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const fromEnv = (env.FALCON_DEVNET_RECIPIENT_KEYPAIR || '').trim();
  return fromEnv || defaultRecipientKeypairPath(senderKeypairPath);
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path, constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

/** Load or create a recipient keypair JSON (solana-keygen byte array). Never logs secret bytes. */
export async function loadOrCreateRecipientKeypair(path: string): Promise<{
  address: string;
  path: string;
  created: boolean;
}> {
  const web3 = loadSolanaWeb3();
  if (await pathExists(path)) {
    const raw = JSON.parse(await readFile(path, 'utf8')) as number[];
    const kp = web3.Keypair.fromSecretKey(Uint8Array.from(raw));
    return { address: kp.publicKey.toBase58(), path, created: false };
  }
  await mkdir(dirname(path), { recursive: true });
  const kp = web3.Keypair.generate();
  await writeFile(path, `${JSON.stringify(Array.from(kp.secretKey))}\n`, { mode: 0o600 });
  return { address: kp.publicKey.toBase58(), path, created: true };
}

export async function loadKeypairAddress(path: string): Promise<string> {
  const web3 = loadSolanaWeb3();
  const raw = JSON.parse(await readFile(path, 'utf8')) as number[];
  const kp = web3.Keypair.fromSecretKey(Uint8Array.from(raw));
  return kp.publicKey.toBase58();
}

/**
 * Resolve from/to for a transfer.
 * - Normal: sender → --to | persisted recipient
 * - --return: recipient → sender (requires recipient keypair on disk)
 */
export async function resolveTransferEndpoints(options: {
  senderKeypairPath: string;
  toAddress?: string;
  returnFunds?: boolean;
  env?: NodeJS.ProcessEnv;
}): Promise<{
  fromKeypairPath: string;
  toAddress: string;
  recipientKeypairPath: string;
  recipientCreated: boolean;
  direction: 'outbound' | 'return';
}> {
  const env = options.env ?? process.env;
  const recipientKeypairPath = resolveRecipientKeypairPath(options.senderKeypairPath, env);

  if (options.returnFunds) {
    if (!(await pathExists(recipientKeypairPath))) {
      throw new Error(
        `Cannot --return: recipient keypair missing at ${recipientKeypairPath}. Run an outbound transfer first (or set FALCON_DEVNET_RECIPIENT_KEYPAIR).`,
      );
    }
    const senderAddress = await loadKeypairAddress(options.senderKeypairPath);
    return {
      fromKeypairPath: recipientKeypairPath,
      toAddress: senderAddress,
      recipientKeypairPath,
      recipientCreated: false,
      direction: 'return',
    };
  }

  if (options.toAddress?.trim()) {
    return {
      fromKeypairPath: options.senderKeypairPath,
      toAddress: options.toAddress.trim(),
      recipientKeypairPath,
      recipientCreated: false,
      direction: 'outbound',
    };
  }

  const recipient = await loadOrCreateRecipientKeypair(recipientKeypairPath);
  return {
    fromKeypairPath: options.senderKeypairPath,
    toAddress: recipient.address,
    recipientKeypairPath: recipient.path,
    recipientCreated: recipient.created,
    direction: 'outbound',
  };
}
