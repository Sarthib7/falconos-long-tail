import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareUnsignedDevnetUsdcTransfer } from '../devnet/transfer.ts';

test('unsigned Devnet prepare refuses ephemeral recipient when toAddress is missing', async () => {
  const previous = process.env.FALCON_DEVNET_RECIPIENT_KEYPAIR;
  delete process.env.FALCON_DEVNET_RECIPIENT_KEYPAIR;
  try {
    await assert.rejects(
      () =>
        prepareUnsignedDevnetUsdcTransfer({
          fromAddress: '11111111111111111111111111111111',
          amountUsdc: 0.1,
        }),
      /toAddress is required|FALCON_DEVNET_RECIPIENT_KEYPAIR/,
    );
  } finally {
    if (previous === undefined) delete process.env.FALCON_DEVNET_RECIPIENT_KEYPAIR;
    else process.env.FALCON_DEVNET_RECIPIENT_KEYPAIR = previous;
  }
});
