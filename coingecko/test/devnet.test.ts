import assert from 'node:assert/strict';
import test from 'node:test';
import { DEVNET_GENESIS_HASH, MAX_USDC_AMOUNT, MAX_USDC_BASE_UNITS } from '../devnet/constants.ts';
import { fixtureRiskOrInsufficient, formatGateOutput } from '../devnet/e2e.ts';
import { assertAmountWithinCap, gateDevnetTransfer, usdcToBaseUnits } from '../devnet/gate.ts';
import { assertDevnetGenesis, DevnetGuardError } from '../devnet/guard.ts';
import { jsonStringifySafe } from '../devnet/json.ts';
import { defaultRecipientKeypairPath, resolveRecipientKeypairPath } from '../devnet/recipient.ts';
import {
  formatSimulationRefusal,
  resolveTransferFeePayerPath,
  resolveTransferSigners,
} from '../devnet/transfer.ts';

test('offline fixtures without a risk row fail closed as INSUFFICIENT_DATA', () => {
  // Regression: missing risk data must never be substituted with LOW_CONCERN.
  const missing = fixtureRiskOrInsufficient([]);
  assert.equal(missing.verdict, 'INSUFFICIENT_DATA');
  const gate = gateDevnetTransfer({ verdict: String(missing.verdict), amountUsdc: 0.5 });
  assert.equal(gate.allowed, false);

  const present = fixtureRiskOrInsufficient([
    { kind: 'preswap_risk_check', verdict: 'ELEVATED', score: 42 },
  ]);
  assert.equal(present.verdict, 'ELEVATED');
  assert.equal(present.score, 42);
});

test('amount cap rejects above 5 USDC and accepts at the boundary', () => {
  assert.equal(usdcToBaseUnits(1).toString(), '1000000');
  assert.equal(assertAmountWithinCap(MAX_USDC_AMOUNT), MAX_USDC_BASE_UNITS);
  assert.throws(() => assertAmountWithinCap(MAX_USDC_AMOUNT + 0.000001), /hard cap/i);
  assert.throws(() => assertAmountWithinCap(0), /positive/i);
  assert.throws(() => assertAmountWithinCap(-1), /positive/i);
});

test('gate stops HIGH_CONCERN and INSUFFICIENT_DATA', () => {
  const high = gateDevnetTransfer({ verdict: 'HIGH_CONCERN', amountUsdc: 0.5 });
  assert.equal(high.allowed, false);
  assert.match(high.reason, /HIGH_CONCERN/);

  const missing = gateDevnetTransfer({ verdict: 'INSUFFICIENT_DATA', amountUsdc: 0.5 });
  assert.equal(missing.allowed, false);
  assert.match(missing.reason, /INSUFFICIENT_DATA/);

  const ok = gateDevnetTransfer({ verdict: 'LOW_CONCERN', amountUsdc: 0.5 });
  assert.equal(ok.allowed, true);
  assert.equal(ok.amountBaseUnits, 500_000n);

  const elevated = gateDevnetTransfer({ verdict: 'ELEVATED', amountUsdc: 1 });
  assert.equal(elevated.allowed, true);

  const capped = gateDevnetTransfer({ verdict: 'LOW_CONCERN', amountUsdc: 10 });
  assert.equal(capped.allowed, false);
  assert.match(capped.reason, /hard cap/i);
});

test('devnet genesis guard accepts Devnet and refuses other hashes', async () => {
  const ok = await assertDevnetGenesis({
    getGenesisHash: async () => DEVNET_GENESIS_HASH,
  });
  assert.equal(ok, DEVNET_GENESIS_HASH);

  await assert.rejects(
    () =>
      assertDevnetGenesis({
        getGenesisHash: async () => '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
      }),
    (error: unknown) => {
      assert.ok(error instanceof DevnetGuardError);
      assert.match(String(error), /not Solana Devnet|Never use mainnet/i);
      return true;
    },
  );

  // Refuse the common wrong/truncated lookalike so a typo cannot pass as Devnet.
  await assert.rejects(
    () =>
      assertDevnetGenesis({
        getGenesisHash: async () => 'EtWTRABZaYq6iMfeYKouRuLGEpYEQKQgBqH7fPvzvBj',
      }),
    DevnetGuardError,
  );
});

test('CLI gate output path serializes BigInt without crashing', () => {
  const gate = gateDevnetTransfer({ verdict: 'LOW_CONCERN', amountUsdc: 1 });
  assert.equal(typeof gate.amountBaseUnits, 'bigint');
  assert.doesNotThrow(() => jsonStringifySafe({ gate }));
  const text = formatGateOutput({
    verdict: 'LOW_CONCERN',
    score: 0,
    kind: 'preswap_risk_check',
    amountUsdc: 1,
  });
  assert.match(text, /"amountBaseUnits": "1000000"/);
  assert.doesNotThrow(() => JSON.parse(text));
});

test('recipient path defaults next to sender and honors env override', () => {
  assert.equal(
    defaultRecipientKeypairPath('/tmp/wallets/id.json'),
    '/tmp/wallets/id.recipient.json',
  );
  assert.equal(
    resolveRecipientKeypairPath('/tmp/wallets/id.json', {
      FALCON_DEVNET_RECIPIENT_KEYPAIR: '/tmp/custom-recipient.json',
    }),
    '/tmp/custom-recipient.json',
  );
});

test('--return uses sender as fee payer and dual-signs when keys differ', () => {
  assert.equal(
    resolveTransferFeePayerPath({
      direction: 'outbound',
      senderKeypairPath: '/tmp/wallets/id.json',
    }),
    undefined,
  );
  assert.equal(
    resolveTransferFeePayerPath({
      direction: 'return',
      senderKeypairPath: '/tmp/wallets/id.json',
    }),
    '/tmp/wallets/id.json',
  );

  const from = {
    publicKey: {
      equals: (other: { toBase58(): string }) => other.toBase58() === 'From',
      toBase58: () => 'From',
    },
  };
  const feePayer = {
    publicKey: {
      equals: (other: { toBase58(): string }) => other.toBase58() === 'Fee',
      toBase58: () => 'Fee',
    },
  };
  // Same identity → single signer
  const one = resolveTransferSigners({
    from: { publicKey: { equals: () => true } } as never,
    feePayer: { publicKey: { equals: () => true } } as never,
  });
  assert.equal(one.length, 1);

  const dual = resolveTransferSigners({
    from: from as never,
    feePayer: feePayer as never,
  });
  assert.equal(dual.length, 2);
  assert.equal(dual[0], feePayer);
  assert.equal(dual[1], from);
});

test('simulation refusal payload includes err and logs', () => {
  const text = formatSimulationRefusal({
    err: { InstructionError: [0, 'Custom'] },
    logs: ['Program log: Error: insufficient funds for rent'],
    unitsConsumed: 1200,
  });
  const parsed = JSON.parse(text) as {
    kind: string;
    err: unknown;
    logs: string[];
    unitsConsumed: number;
  };
  assert.equal(parsed.kind, 'devnet_simulation_error');
  assert.deepEqual(parsed.logs, ['Program log: Error: insufficient funds for rent']);
  assert.equal(parsed.unitsConsumed, 1200);
  assert.ok(parsed.err);
});
