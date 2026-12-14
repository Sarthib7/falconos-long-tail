#!/usr/bin/env node
/**
 * Devnet end-to-end harness (Sarthi-approved Devnet testing only — never mainnet).
 *
 *   FALCON_DEVNET_KEYPAIR=/path/to/id.json npm run coingecko:devnet-e2e -- \
 *     --coin-id jupiter-exchange-solana --amount 0.1
 *
 * Adds --send only after reviewing the printed decoded instructions + simulation.
 * Key material is never logged.
 *
 * Solana deps: `@solana/web3.js` and `@solana/spl-token` are root package dependencies.
 * If they are missing, run `npm install` at the repo root (or `npm --prefix mesh install` as a fallback).
 */
import { parseArgs } from 'node:util';
import { createCoinGeckoClient } from '../client.ts';
import { loadCoinGeckoConfig } from '../config.ts';
import { COINGECKO_ATTRIBUTION, NOT_FINANCIAL_ADVICE } from '../attribution.ts';
import { runPreswapRiskCheck } from '../flows/risk.ts';
import { DEFAULT_DEVNET_RPC, DEVNET_USDC_MINT, MAX_USDC_AMOUNT } from './constants.ts';
import { gateDevnetTransfer } from './gate.ts';
import { jsonStringifySafe } from './json.ts';
import { resolveTransferEndpoints } from './recipient.ts';
import {
  formatSimulationRefusal,
  prepareDevnetUsdcTransfer,
  printTransferReview,
  resolveTransferFeePayerPath,
  sendPreparedDevnetTransfer,
} from './transfer.ts';

const HELP = `FalconOS Coingecko Devnet e2e (DEVNET ONLY)

Flow:
  1. Run falcon_cg_preswap_risk (or offline fixture) on a token
  2. Gate: HIGH_CONCERN / INSUFFICIENT_DATA stop; else continue
  3. Build a Devnet SPL transfer of Devnet test USDC (mint ${DEVNET_USDC_MINT})
     — moves USDC, not the researched/checked token mint
  4. Simulate + print decoded instructions
  5. Send only with --send (cap ${MAX_USDC_AMOUNT} USDC)

Env:
  FALCON_DEVNET_KEYPAIR            path to solana-keygen JSON (required; never logged)
  FALCON_DEVNET_RECIPIENT_KEYPAIR  persistent recipient keypair (default: <sender>.recipient.json)
  FALCON_DEVNET_RPC                default ${DEFAULT_DEVNET_RPC}
  COINGECKO_API_KEY                optional live risk; else --offline fixture

Deps:
  npm install   # installs @solana/web3.js + @solana/spl-token at repo root
  # fallback if root install skipped: npm --prefix mesh install

Flags:
  --coin-id <id>          CoinGecko coin id for risk (default jupiter-exchange-solana)
  --contract <mint>       Solana mint for risk
  --amount <usdc>         transfer size (default 0.1, max ${MAX_USDC_AMOUNT})
  --notional <usd>        risk notional (default 500)
  --offline               fixture risk check
  --send                  actually broadcast on Devnet after review print
  --to <address>          destination pubkey (skips persisted recipient)
  --return                send from persisted recipient back to the sender
                          (recipient signs transfer; sender remains fee payer)
`;

/** Offline fixture risk rows may omit preswap_risk_check — never fabricate a
    LOW_CONCERN pass; fail closed with INSUFFICIENT_DATA (the gate stops). */
export function fixtureRiskOrInsufficient(toolResults: Array<Record<string, unknown>>): Record<string, unknown> {
  return (
    toolResults.find((row) => row.kind === 'preswap_risk_check') ||
    ({ kind: 'preswap_risk_check', verdict: 'INSUFFICIENT_DATA', score: null } as Record<string, unknown>)
  );
}

/** Build the gate JSON payload (used by CLI + tests). BigInt-safe. */
export function formatGateOutput(input: {
  verdict: string;
  score: unknown;
  kind: unknown;
  amountUsdc: number;
}): string {
  const gate = gateDevnetTransfer({ verdict: input.verdict, amountUsdc: input.amountUsdc });
  return jsonStringifySafe({
    kind: 'devnet_e2e_gate',
    attribution: COINGECKO_ATTRIBUTION,
    disclaimer: NOT_FINANCIAL_ADVICE,
    risk: { verdict: input.verdict, score: input.score, kind: input.kind },
    gate,
    network: 'devnet',
  });
}

export async function main(argv: string[]): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    strict: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      'coin-id': { type: 'string' },
      contract: { type: 'string' },
      amount: { type: 'string' },
      notional: { type: 'string' },
      offline: { type: 'boolean' },
      send: { type: 'boolean' },
      to: { type: 'string' },
      return: { type: 'boolean' },
    },
  });

  if (values.help) {
    process.stdout.write(HELP);
    return 0;
  }

  const keypairPath = (process.env.FALCON_DEVNET_KEYPAIR || '').trim();
  if (!keypairPath) {
    process.stderr.write('FALCON_DEVNET_KEYPAIR is required (path to keypair JSON). Key contents are never logged.\n');
    return 2;
  }

  const amountUsdc = values.amount ? Number(values.amount) : 0.1;
  const notionalUsd = values.notional ? Number(values.notional) : 500;
  const offline = Boolean(values.offline) || !process.env.COINGECKO_API_KEY?.trim();
  const coinId = values['coin-id'] || 'jupiter-exchange-solana';
  const contractAddress = values.contract;

  let risk: Record<string, unknown>;
  if (offline) {
    if (contractAddress) {
      process.stderr.write(
        '--contract cannot be risk-checked offline (fixtures are keyed by coin id); rerun without --offline and with COINGECKO_API_KEY.\n',
      );
      return 2;
    }
    const { runAskAgent } = await import('../flows/ask.ts');
    const ask = await runAskAgent(null, {
      question: `is ${coinId} OK to swap ${notionalUsd} dollars into?`,
      offline: true,
      mode: 'fixture',
    });
    const toolResults = (ask.toolResults as Array<Record<string, unknown>>) || [];
    risk = fixtureRiskOrInsufficient(toolResults);
  } else {
    const client = createCoinGeckoClient({ config: loadCoinGeckoConfig() });
    risk = await runPreswapRiskCheck(client, {
      coinId: contractAddress ? undefined : coinId,
      contractAddress,
      notionalUsd,
    });
  }

  const verdict = String(risk.verdict || 'INSUFFICIENT_DATA');
  const gateJson = formatGateOutput({
    verdict,
    score: risk.score,
    kind: risk.kind,
    amountUsdc,
  });
  process.stdout.write(`${gateJson}\n`);

  const gate = gateDevnetTransfer({ verdict, amountUsdc });
  if (!gate.allowed) {
    process.stderr.write(`Gate stopped the Devnet transfer: ${gate.reason}\n`);
    return 3;
  }

  const endpoints = await resolveTransferEndpoints({
    senderKeypairPath: keypairPath,
    toAddress: values.to,
    returnFunds: Boolean(values.return),
  });
  process.stdout.write(
    `${jsonStringifySafe({
      kind: 'devnet_e2e_endpoints',
      direction: endpoints.direction,
      toAddress: endpoints.toAddress,
      recipientKeypairPath: endpoints.recipientKeypairPath,
      recipientCreated: endpoints.recipientCreated,
      note: 'Recipient keypair path is listed for reuse; secret bytes are never logged.',
    })}\n`,
  );

  const feePayerKeypairPath = resolveTransferFeePayerPath({
    direction: endpoints.direction,
    senderKeypairPath: keypairPath,
  });
  const preparedBundle = await prepareDevnetUsdcTransfer({
    keypairPath: endpoints.fromKeypairPath,
    amountUsdc,
    rpcUrl: process.env.FALCON_DEVNET_RPC,
    toAddress: endpoints.toAddress,
    mint: DEVNET_USDC_MINT,
    feePayerKeypairPath,
  });
  printTransferReview(preparedBundle.prepared);

  if (preparedBundle.prepared.simulation.err) {
    process.stderr.write('Simulation returned an error; refusing to send.\n');
    process.stderr.write(`${formatSimulationRefusal(preparedBundle.prepared.simulation)}\n`);
    return 4;
  }

  if (!values.send) {
    process.stdout.write(
      `${jsonStringifySafe({
        kind: 'devnet_e2e_pending_send',
        message: 'Review printed instructions. Re-run with --send to broadcast on Devnet only.',
      })}\n`,
    );
    return 0;
  }

  const sent = await sendPreparedDevnetTransfer({
    connection: preparedBundle.connection,
    transaction: preparedBundle.transaction,
    from: preparedBundle.from,
    signers: preparedBundle.signers,
  });
  process.stdout.write(
    `${jsonStringifySafe({
      kind: 'devnet_e2e_sent',
      signature: sent.signature,
      explorerUrl: sent.explorerUrl,
      cluster: 'devnet',
      direction: endpoints.direction,
    })}\n`,
  );
  return 0;
}

const isDirectRun =
  process.argv[1] &&
  (process.argv[1].endsWith('coingecko/devnet/e2e.ts') || process.argv[1].endsWith('coingecko/devnet/e2e.js'));

if (isDirectRun) {
  const code = await main(process.argv.slice(2)).catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    if (/Unable to load Solana SDK|Cannot find module '@solana/i.test(message)) {
      process.stderr.write(
        `${message}\nInstall Solana deps: npm install\n(or fallback: npm --prefix mesh install)\n`,
      );
    } else {
      process.stderr.write(`${message}\n`);
    }
    return 1;
  });
  process.exit(code);
}
