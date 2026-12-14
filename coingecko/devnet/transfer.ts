/**
 * Build / simulate / (optionally) send a Devnet SPL USDC transfer.
 * Never logs key material. Devnet only.
 */
import { readFile } from 'node:fs/promises';
import {
  DEVNET_USDC_MINT,
  DEFAULT_DEVNET_RPC,
  explorerTxUrl,
  MAX_USDC_AMOUNT,
} from './constants.ts';
import { assertAmountWithinCap } from './gate.ts';
import { assertDevnetGenesis } from './guard.ts';
import { jsonStringifySafe } from './json.ts';
import { loadSolanaWeb3, loadSplToken } from './solana-load.ts';

export interface PreparedDevnetTransfer {
  fromAddress: string;
  toAddress: string;
  feePayerAddress: string;
  mint: string;
  amountUsdc: number;
  amountBaseUnits: string;
  instructions: Array<{ programId: string; keys: string[]; dataBase64: string }>;
  serializedMessageBase64: string;
  simulation: { err: unknown; logs: string[] | null; unitsConsumed?: number };
  explorerCluster: 'devnet';
}

type Web3 = ReturnType<typeof loadSolanaWeb3>;
type Keypair = InstanceType<Web3['Keypair']>;
type PublicKey = InstanceType<Web3['PublicKey']>;
type Transaction = InstanceType<Web3['Transaction']>;
type Connection = InstanceType<Web3['Connection']>;

function decodeKeypairSecret(raw: string): Uint8Array {
  const trimmed = raw.trim();
  if (trimmed.startsWith('[')) {
    const arr = JSON.parse(trimmed) as number[];
    return Uint8Array.from(arr);
  }
  throw new Error('Keypair file must be a JSON byte array (solana-keygen format)');
}

/** Load a keypair from disk. Never log the path contents. */
export async function loadKeypairFromPath(path: string) {
  const web3 = loadSolanaWeb3();
  const raw = await readFile(path, 'utf8');
  const secret = decodeKeypairSecret(raw);
  return web3.Keypair.fromSecretKey(secret);
}

/**
 * For --return, the recipient is the token authority but usually has no SOL.
 * Keep the funded sender as fee payer (and ATA rent payer) so simulation/send work.
 */
export function resolveTransferFeePayerPath(options: {
  direction: 'outbound' | 'return';
  senderKeypairPath: string;
}): string | undefined {
  return options.direction === 'return' ? options.senderKeypairPath : undefined;
}

/** Unique signers for send: fee payer first, then token authority when distinct. */
export function resolveTransferSigners(options: {
  from: Keypair;
  feePayer: Keypair;
}): Keypair[] {
  if (options.feePayer.publicKey.equals(options.from.publicKey)) {
    return [options.from];
  }
  return [options.feePayer, options.from];
}

export function formatSimulationRefusal(simulation: PreparedDevnetTransfer['simulation']): string {
  return jsonStringifySafe({
    kind: 'devnet_simulation_error',
    err: simulation.err,
    logs: simulation.logs,
    unitsConsumed: simulation.unitsConsumed,
  });
}

export async function prepareDevnetUsdcTransfer(options: {
  keypairPath: string;
  amountUsdc: number;
  rpcUrl?: string;
  toAddress?: string;
  mint?: string;
  /** When set (e.g. --return), this keypair pays fees / ATA rent; keypairPath remains token authority. */
  feePayerKeypairPath?: string;
}): Promise<{
  prepared: PreparedDevnetTransfer;
  /** Ephemeral destination keypair secret (hex) only when generated — caller must not log. */
  generatedToSecret?: Uint8Array;
  connection: Connection;
  from: Keypair;
  feePayer: Keypair;
  signers: Keypair[];
  toPubkey: PublicKey;
  transaction: Transaction;
}> {
  const amountBaseUnits = assertAmountWithinCap(options.amountUsdc);
  const web3 = loadSolanaWeb3();
  const spl = loadSplToken();
  const rpcUrl = (options.rpcUrl || process.env.FALCON_DEVNET_RPC || DEFAULT_DEVNET_RPC).trim();
  const connection = new web3.Connection(rpcUrl, 'confirmed');
  await assertDevnetGenesis(connection);

  const from = await loadKeypairFromPath(options.keypairPath);
  const feePayer = options.feePayerKeypairPath
    ? await loadKeypairFromPath(options.feePayerKeypairPath)
    : from;
  let generatedToSecret: Uint8Array | undefined;
  let toPubkey: PublicKey;
  if (options.toAddress) {
    toPubkey = new web3.PublicKey(options.toAddress);
  } else {
    const generated = web3.Keypair.generate();
    generatedToSecret = generated.secretKey;
    toPubkey = generated.publicKey;
  }

  const mint = new web3.PublicKey(options.mint || DEVNET_USDC_MINT);
  const fromAta = await spl.getAssociatedTokenAddress(mint, from.publicKey);
  const toAta = await spl.getAssociatedTokenAddress(mint, toPubkey);

  const transaction = new web3.Transaction();
  const toInfo = await connection.getAccountInfo(toAta);
  if (!toInfo) {
    // Fee payer covers ATA rent so a SOL-less token authority (return path) can still transfer.
    transaction.add(
      spl.createAssociatedTokenAccountInstruction(feePayer.publicKey, toAta, toPubkey, mint),
    );
  }
  transaction.add(
    spl.createTransferInstruction(fromAta, toAta, from.publicKey, amountBaseUnits),
  );
  transaction.feePayer = feePayer.publicKey;
  const latest = await connection.getLatestBlockhash('confirmed');
  transaction.recentBlockhash = latest.blockhash;

  const signers = resolveTransferSigners({ from, feePayer });
  const message = transaction.compileMessage();
  // Pass signers so web3 can attach temporary signatures for a realistic simulation.
  const simulation = await connection.simulateTransaction(transaction, signers);
  const instructions = transaction.instructions.map((ix: any) => ({
    programId: ix.programId.toBase58(),
    keys: ix.keys.map(
      (key: any) => `${key.pubkey.toBase58()}${key.isSigner ? ':signer' : ''}${key.isWritable ? ':w' : ':r'}`,
    ),
    dataBase64: Buffer.from(ix.data).toString('base64'),
  }));

  const prepared: PreparedDevnetTransfer = {
    fromAddress: from.publicKey.toBase58(),
    toAddress: toPubkey.toBase58(),
    feePayerAddress: feePayer.publicKey.toBase58(),
    mint: mint.toBase58(),
    amountUsdc: options.amountUsdc,
    amountBaseUnits: amountBaseUnits.toString(),
    instructions,
    serializedMessageBase64: Buffer.from(message.serialize()).toString('base64'),
    simulation: {
      err: simulation.value.err,
      logs: simulation.value.logs,
      unitsConsumed: simulation.value.unitsConsumed,
    },
    explorerCluster: 'devnet',
  };

  return { prepared, generatedToSecret, connection, from, feePayer, signers, toPubkey, transaction };
}

/** Build an unsigned Devnet USDC transfer for a known fee-payer pubkey (Privy / external signer). */
export async function prepareUnsignedDevnetUsdcTransfer(options: {
  fromAddress: string;
  amountUsdc: number;
  rpcUrl?: string;
  toAddress?: string;
  mint?: string;
}): Promise<{
  prepared: PreparedDevnetTransfer;
  serializedTransactionBase64: string;
}> {
  const amountBaseUnits = assertAmountWithinCap(options.amountUsdc);
  const web3 = loadSolanaWeb3();
  const spl = loadSplToken();
  const fromPubkey = new web3.PublicKey(options.fromAddress);
  // Never generate a throwaway recipient — its secret would be discarded and
  // Devnet USDC would be unrecoverable. Callers must pass toAddress or set
  // FALCON_DEVNET_RECIPIENT_KEYPAIR to a persisted keypair path.
  let resolvedTo = (options.toAddress || '').trim();
  if (!resolvedTo) {
    const recipientPath = (process.env.FALCON_DEVNET_RECIPIENT_KEYPAIR || '').trim();
    if (!recipientPath) {
      throw new Error(
        'toAddress is required for unsigned Devnet transfers (or set FALCON_DEVNET_RECIPIENT_KEYPAIR to a recoverable keypair path)',
      );
    }
    const { loadOrCreateRecipientKeypair } = await import('./recipient.ts');
    const recipient = await loadOrCreateRecipientKeypair(recipientPath);
    resolvedTo = recipient.address;
  }
  const toPubkey = new web3.PublicKey(resolvedTo);
  const rpcUrl = (options.rpcUrl || process.env.FALCON_DEVNET_RPC || DEFAULT_DEVNET_RPC).trim();
  const connection = new web3.Connection(rpcUrl, 'confirmed');
  await assertDevnetGenesis(connection);
  const mint = new web3.PublicKey(options.mint || DEVNET_USDC_MINT);
  const fromAta = await spl.getAssociatedTokenAddress(mint, fromPubkey);
  const toAta = await spl.getAssociatedTokenAddress(mint, toPubkey);

  const transaction = new web3.Transaction();
  const toInfo = await connection.getAccountInfo(toAta);
  if (!toInfo) {
    transaction.add(
      spl.createAssociatedTokenAccountInstruction(fromPubkey, toAta, toPubkey, mint),
    );
  }
  transaction.add(
    spl.createTransferInstruction(fromAta, toAta, fromPubkey, amountBaseUnits),
  );
  transaction.feePayer = fromPubkey;
  const latest = await connection.getLatestBlockhash('confirmed');
  transaction.recentBlockhash = latest.blockhash;

  const simulation = await connection.simulateTransaction(transaction);
  const message = transaction.compileMessage();
  const instructions = transaction.instructions.map((ix: any) => ({
    programId: ix.programId.toBase58(),
    keys: ix.keys.map(
      (key: any) => `${key.pubkey.toBase58()}${key.isSigner ? ':signer' : ''}${key.isWritable ? ':w' : ':r'}`,
    ),
    dataBase64: Buffer.from(ix.data).toString('base64'),
  }));

  return {
    prepared: {
      fromAddress: fromPubkey.toBase58(),
      toAddress: toPubkey.toBase58(),
      feePayerAddress: fromPubkey.toBase58(),
      mint: mint.toBase58(),
      amountUsdc: options.amountUsdc,
      amountBaseUnits: amountBaseUnits.toString(),
      instructions,
      serializedMessageBase64: Buffer.from(message.serialize()).toString('base64'),
      simulation: {
        err: simulation.value.err,
        logs: simulation.value.logs,
        unitsConsumed: simulation.value.unitsConsumed,
      },
      explorerCluster: 'devnet',
    },
    serializedTransactionBase64: transaction
      .serialize({ requireAllSignatures: false, verifySignatures: false })
      .toString('base64'),
  };
}

export async function sendPreparedDevnetTransfer(options: {
  connection: Connection;
  transaction: Transaction;
  from: Keypair;
  /** Prefer explicit signers (fee payer + token authority). Defaults to [from]. */
  signers?: Keypair[];
}): Promise<{ signature: string; explorerUrl: string }> {
  // Re-check genesis immediately before send.
  await assertDevnetGenesis(options.connection);
  const signers = options.signers?.length ? options.signers : [options.from];
  const signature = await options.connection.sendTransaction(options.transaction, signers, {
    skipPreflight: false,
    preflightCommitment: 'confirmed',
  });
  await options.connection.confirmTransaction(signature, 'confirmed');
  return { signature, explorerUrl: explorerTxUrl(signature, 'devnet') };
}

export function printTransferReview(prepared: PreparedDevnetTransfer): void {
  process.stdout.write(
    `${jsonStringifySafe({
      kind: 'devnet_transfer_review',
      network: 'devnet',
      maxUsdcCap: MAX_USDC_AMOUNT,
      fromAddress: prepared.fromAddress,
      toAddress: prepared.toAddress,
      feePayerAddress: prepared.feePayerAddress,
      mint: prepared.mint,
      amountUsdc: prepared.amountUsdc,
      amountBaseUnits: prepared.amountBaseUnits,
      instructions: prepared.instructions,
      simulation: prepared.simulation,
      note: 'Observation/review only until --send. Never mainnet.',
    })}\n`,
  );
}
