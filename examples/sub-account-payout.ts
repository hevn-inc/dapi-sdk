import { randomUUID } from 'node:crypto';

import { DeveloperKey, Hevn, HevnApiError, IntentRefused, type Hex } from '../src/index.ts';

const [clientId, accountId, contactId, amount, address] = process.argv.slice(2);
if (!clientId || !accountId || !contactId || !amount) {
  console.error('usage: node examples/sub-account-payout.ts <cl_…> <acc_…> <ct_…> <amount> [0xrecipient]');
  process.exit(1);
}

const hevn = Hevn.connect({ key: DeveloperKey.fromEnv(), email: process.env.HEVN_EMAIL ?? '' });
const client = hevn.actingAs(clientId);

try {
  // Refuses an id that is not a sub account of this client before anything is booked.
  const account = await client.accounts.sub(accountId);
  console.log('paying from', account.accountId, account.label ?? '', account.address, 'USDC', account.balance);

  // Signed with the developer key, exactly like a payout from the client's wallet: the answer is a debit to co-sign.
  // With an acc_ source the SDK never signs the wallet's intent, and a wallet transfer nobody expected is refused.
  const { prepared, receipt } = await client.payouts.send(
    { contactId, amount, sourceAccount: account.accountId },
    { debit: { token: 'USDC', amount, address: address as Hex | undefined }, quote: { fromAmount: amount } },
    { idempotencyKey: `example-sub-payout-${randomUUID()}` },
  );
  console.log('payout', prepared.id, prepared.authorization, receipt.status, receipt.transactionHash ?? '');

  // The debit left the sub account, so the row is in its ledger and its balance, not the wallet's.
  const { items } = await client.transactions.list({ accountId: account.accountId, limit: 5 });
  for (const row of items) console.log('row', row.id, row.type, row.status, row.isIncome ? 'in' : 'out', row.from?.amount ?? '', row.from?.currency ?? '');
} catch (error) {
  if (error instanceof IntentRefused) {
    console.error('refused to sign:', error.code, error.message, error.details);
    process.exit(2);
  }
  if (error instanceof HevnApiError) {
    console.error('payout refused:', error.status, error.code, error.message);
    process.exit(2);
  }
  throw error;
}
