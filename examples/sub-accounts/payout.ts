import { randomUUID } from 'node:crypto';

import { DeveloperKey, Hevn, HevnApiError, IntentRefused, type Hex } from '../../src/index.ts';

const [accountId, contactId, amount, route] = process.argv.slice(2);
if (!accountId || !contactId || !amount) {
  console.error('usage: node examples/sub-accounts/payout.ts <acc_…> <ct_…> <amount> [bnk_… | 0xrecipient]');
  process.exit(1);
}

// A bank contact is paid through a bank account opened on this same sub account: pass its bnk_ id, or the API answers
// payout_bank_required (payout_bank_mismatch for one opened elsewhere). An on-chain contact takes its 0x address to pin instead.
const bankId = route?.startsWith('bnk_') ? route : undefined;
const address = route?.startsWith('0x') ? (route as Hex) : undefined;

const { own } = new Hevn({ key: DeveloperKey.fromEnv(), email: process.env.HEVN_EMAIL ?? '' });

try {
  // Refuses an id that is not a sub account of your own account before anything is booked.
  const account = await own.accounts.sub(accountId);
  console.log('paying from', account.accountId, account.label ?? '', account.address, 'USDC', account.balance);

  // Signed with the developer key, exactly like a payout from your main wallet: the answer is a debit to co-sign.
  // With an acc_ source the SDK never signs the main wallet's intent, and a wallet transfer nobody expected is refused.
  const { prepared, receipt } = await own.payouts.send(
    { contactId, amount, sourceAccount: account.accountId, bankId },
    { debit: { token: 'USDC', amount, address }, quote: { fromAmount: amount } },
    { idempotencyKey: `example-sub-payout-${randomUUID()}` },
  );
  console.log('payout', prepared.id, prepared.authorization, receipt.status, receipt.transactionHash ?? '');

  // The debit left the sub account, so the row is in its ledger and its balance, not the main wallet's.
  const { items } = await own.transactions.list({ accountId: account.accountId, limit: 5 });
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
