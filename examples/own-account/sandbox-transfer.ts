import { randomUUID } from 'node:crypto';

import { DeveloperKey, Hevn, HevnApiError, pollUntil, type Hex } from '../../src/index.ts';

const [toId, amount = '0.10'] = process.argv.slice(2);
if (!toId) {
  console.error('usage: node examples/own-account/sandbox-transfer.ts <cl_to> [amount]');
  process.exit(1);
}

const runId = randomUUID().slice(0, 8);
const hevn = new Hevn({ key: DeveloperKey.fromEnv(), email: process.env.HEVN_EMAIL ?? '' });
const to = await hevn.clients.client(toId).profile();

// The sandbox faucet credits test USDC straight to your main wallet, while it holds less than 1.
try {
  const credit = await pollUntil(
    () => hevn.own.sandbox.deposit({ amount, token: 'USDC' }, { idempotencyKey: `example-${runId}-payin` }),
    (seen) => seen.status !== 'submitted',
    { deadlineMs: 180_000, firstMs: 5_000, capMs: 15_000 },
  );
  console.log('sandbox credit', credit.status);
} catch (error) {
  if (!(error instanceof HevnApiError) || error.code !== 'sandbox_faucet_balance_too_high') throw error;
  console.log('sandbox credit', 'skipped');
}

// The payout leaves your own wallet, so the developer key signs it; the client only receives.
const contact = await hevn.own.contacts.create({ name: `Example ${toId}`, account: { accountType: 'email', email: to.email } });
const { prepared, receipt } = await hevn.own.payouts.send(
  { contactId: contact.id, amount },
  { debit: { token: 'USDC', amount, address: to.baseSmartWallet as Hex } },
  { idempotencyKey: `example-${runId}-transfer` },
);
console.log('payout', prepared.id, receipt.status, receipt.transactionHash ?? '');
