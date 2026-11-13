import { randomUUID } from 'node:crypto';

import { DeveloperKey, Hevn, HevnApiError, IntentRefused } from '../src/index.ts';

const [clientId, accountId, amount, otherAccountId] = process.argv.slice(2);
if (!clientId || !accountId || !amount) {
  console.error('usage: node examples/sub-account-move.ts <cl_…> <acc_…> <amount> [acc_… of another sub account]');
  process.exit(1);
}

const hevn = Hevn.connect({ key: DeveloperKey.fromEnv(), email: process.env.HEVN_EMAIL ?? '' });
const client = hevn.actingAs(clientId);

try {
  // A move is a swap that names a sub account: same token on both sides, one for one, no fee.
  const priced = await client.swaps.preview({ sourceAccount: accountId, destinationAccount: 'USDC', amount });
  console.log('move quote', `${priced.quote.fromAmount} ${priced.quote.fromCurrency} -> ${priced.quote.toAmount}`, 'fee', priced.quote.feeAmount);

  // Sub account -> the client's wallet. The SDK reads both addresses itself and signs only a debit that pays the wallet.
  const toWallet = await client.swaps.send(
    { sourceAccount: accountId, destinationAccount: 'USDC', amount },
    { debit: { token: 'USDC', amount } },
    { idempotencyKey: `example-move-out-${randomUUID()}` },
  );
  console.log('moved to wallet', toWallet.prepared.id, toWallet.receipt.status, toWallet.receipt.transactionHash ?? '');

  // The wallet -> a sub account is the same call with the sides swapped; here it puts the money back.
  const back = await client.swaps.send(
    { sourceAccount: 'USDC', destinationAccount: accountId, amount },
    { debit: { token: 'USDC', amount } },
    { idempotencyKey: `example-move-in-${randomUUID()}` },
  );
  console.log('moved back', back.prepared.id, back.receipt.status, back.receipt.transactionHash ?? '');

  // Sub account -> sub account, directly: the debit must pay the address of the destination account.
  if (otherAccountId) {
    const between = await client.swaps.send(
      { sourceAccount: accountId, destinationAccount: otherAccountId, amount },
      { debit: { token: 'USDC', amount } },
      { idempotencyKey: `example-move-between-${randomUUID()}` },
    );
    console.log('moved to', otherAccountId, between.prepared.id, between.receipt.status, between.receipt.transactionHash ?? '');
  }

  const balance = await client.clients.balance();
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
