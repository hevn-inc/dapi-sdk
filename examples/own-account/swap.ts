import { randomUUID } from 'node:crypto';

import { DeveloperKey, Hevn, HevnApiError, type AccountKey } from '../../src/index.ts';

const [from = 'USDC', to = 'EURC', amount = '0.20'] = process.argv.slice(2) as [AccountKey?, AccountKey?, string?];

const { own } = new Hevn({ key: DeveloperKey.fromEnv(), email: process.env.HEVN_EMAIL ?? '' });

try {
  // Preview reserves nothing; it is safe to call on every keystroke.
  const priced = await own.swaps.preview({ sourceAccount: from, destinationAccount: to, amount });
  console.log('swap quote', `${amount} ${from} -> ${priced.quote.toAmount} ${to}`, 'rate', priced.quote.rate, 'fee', priced.quote.feeAmount);

  // A swap converts between the accounts of your own main wallet; the developer key signs it. The answer is a debit
  // or an intent, so the intent is pinned to your wallet too.
  const { prepared, receipt } = await own.swaps.send(
    { sourceAccount: from, destinationAccount: to, amount },
    { debit: { token: from, amount }, intent: { smartWallet: await own.smartWallet() } },
    { idempotencyKey: `swap-${randomUUID()}` },
  );
  console.log('swap', prepared.id, receipt.status, receipt.transactionHash ?? '');
} catch (error) {
  // The sandbox has no exchange venue behind it, so swaps are refused there.
  if (!(error instanceof HevnApiError)) throw error;
  console.error('swap refused:', error.status, error.code, error.message);
  process.exit(2);
}
