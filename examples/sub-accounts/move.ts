import { randomUUID } from 'node:crypto';

import { DeveloperKey, Hevn, HevnApiError, IntentRefused } from '../../src/index.ts';

const [account, amount, other] = process.argv.slice(2);
if (!account || !amount) {
  console.error('usage: node examples/sub-accounts/move.ts <acc_…> <amount> [acc_… of another sub account]');
  process.exit(1);
}

const { own } = new Hevn({ key: DeveloperKey.fromEnv(), email: process.env.HEVN_EMAIL ?? '' });
const accountId = Hevn.accountId(account);

try {
  // A move is a swap that names a sub account of your own account: same token on both sides, one for one, no fee.
  const priced = await own.swaps.preview({ sourceAccount: accountId, destinationAccount: 'USDC', amount });
  console.log('move quote', `${priced.quote.fromAmount} ${priced.quote.fromCurrency} -> ${priced.quote.toAmount}`, 'fee', priced.quote.feeAmount);

  // Sub account -> your main wallet. The SDK reads both addresses itself and signs only a debit that pays the wallet.
  const toWallet = await own.swaps.send(
    { sourceAccount: accountId, destinationAccount: 'USDC', amount },
    { debit: { token: 'USDC', amount } },
    { idempotencyKey: `example-move-out-${randomUUID()}` },
  );
  console.log('moved to wallet', toWallet.prepared.id, toWallet.receipt.status, toWallet.receipt.transactionHash ?? '');

  // The main wallet -> a sub account is the same call with the sides swapped; here it puts the money back.
  const back = await own.swaps.send(
    { sourceAccount: 'USDC', destinationAccount: accountId, amount },
    { debit: { token: 'USDC', amount } },
    { idempotencyKey: `example-move-in-${randomUUID()}` },
  );
  console.log('moved back', back.prepared.id, back.receipt.status, back.receipt.transactionHash ?? '');

  // Sub account -> sub account, directly: the debit must pay the address of the destination account.
  if (other) {
    const between = await own.swaps.send(
      { sourceAccount: accountId, destinationAccount: Hevn.accountId(other), amount },
      { debit: { token: 'USDC', amount } },
      { idempotencyKey: `example-move-between-${randomUUID()}` },
    );
    console.log('moved to', other, between.prepared.id, between.receipt.status, between.receipt.transactionHash ?? '');
  }

  const balance = await own.balance();
  for (const row of balance.accounts) console.log('balance', row.accountId ?? 'wallet', row.account, row.balance);
} catch (error) {
  if (error instanceof IntentRefused) {
    console.error('refused to sign:', error.code, error.message, error.details);
    process.exit(2);
  }
  // Another token, a bank balance or an external account on either side answers source_account_unsupported,
  // account_destination_unsupported or account_not_found.
  if (!(error instanceof HevnApiError)) throw error;
  console.error('move refused:', error.status, error.code, error.message);
  process.exit(2);
}
