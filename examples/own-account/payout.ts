import { randomUUID } from 'node:crypto';

import { DeveloperKey, Hevn, IntentRefused, type Hex } from '../../src/index.ts';

const [contactId, amount, address] = process.argv.slice(2);
if (!contactId || !amount) {
  console.error('usage: node examples/own-account/payout.ts <ct_…> <amount> [0xrecipient]');
  process.exit(1);
}

const hevn = new Hevn({ key: DeveloperKey.fromEnv(), email: process.env.HEVN_EMAIL ?? '' });

try {
  // A payout from your own main wallet: prepared, checked against what you asked for, co-signed with the developer key, confirmed.
  const { prepared, receipt } = await hevn.own.payouts.send(
    { contactId, amount },
    { debit: { token: 'USDC', amount, address: address as Hex | undefined }, quote: { fromAmount: amount } },
    { idempotencyKey: `example-payout-${randomUUID()}` },
  );
  console.log('payout', prepared.id, receipt.status, receipt.transactionHash ?? '');
} catch (error) {
  if (error instanceof IntentRefused) {
    console.error('refused to sign:', error.code, error.message, error.details);
    process.exit(2);
  }
  throw error;
}
