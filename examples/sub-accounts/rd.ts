import { randomUUID } from 'node:crypto';

import { DeveloperKey, Hevn, HevnApiError, IntentRefused } from '../../src/index.ts';

const [label, amount] = process.argv.slice(2);
if (!label) {
  console.error('usage: node examples/sub-accounts/rd.ts <label> [amount of RD to move in from the main wallet]');
  process.exit(1);
}

const { own } = new Hevn({ key: DeveloperKey.fromEnv(), email: process.env.HEVN_EMAIL ?? '' });

try {
  // A sub account holds one token, chosen when it is opened and never changed: USDC unless asset says RD.
  // The sandbox issues no RD and answers account_destination_unsupported.
  const account = await own.accounts.open({ label, asset: 'RD' });
  console.log('account', account.accountId, account.kind, account.asset, account.address, account.label ?? '');

  // Virtual accounts follow the token: an RD sub account takes the products that settle in RD, a USDC one those in USDC.
  const { rails } = await own.banks.list();
  const product = rails.find((rail) => rail.supportedAccounts.includes('RD'))?.product;
  if (product) {
    const requested = await own.banks.open({ product, accountId: account.accountId });
    console.log('rail', requested.product, requested.status ?? '-', 'delivers to', requested.accountId);
    for (const blocker of requested.blockers) console.log('waits on', blocker.code, blocker.message);
  }

  // A move stays in the token: RD from the main wallet's RD account into the RD sub account, one for one.
  // RD <-> USDC is a swap between the main wallet's own accounts, never a move into a sub account of the other token.
  if (amount) {
    const moved = await own.swaps.send(
      { sourceAccount: 'RD', destinationAccount: account.accountId, amount },
      { debit: { token: 'RD', amount } },
      { idempotencyKey: `example-rd-move-${randomUUID()}` },
    );
    console.log('moved in', moved.prepared.id, moved.receipt.status, moved.receipt.transactionHash ?? '');
  }

  const balance = await own.balance();
  for (const row of balance.accounts) console.log('balance', row.accountId ?? 'wallet', row.account, row.balance);
} catch (error) {
  if (error instanceof IntentRefused) {
    console.error('refused to sign:', error.code, error.message, error.details);
    process.exit(2);
  }
  if (!(error instanceof HevnApiError)) throw error;
  console.error('RD sub account refused:', error.status, error.code, error.message);
  process.exit(2);
}
