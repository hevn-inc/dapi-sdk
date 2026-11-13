import { randomUUID } from 'node:crypto';

import { DeveloperKey, Hevn, HevnApiError, IntentRefused } from '../src/index.ts';

const [clientId, label, amount] = process.argv.slice(2);
if (!clientId || !label) {
  console.error('usage: node examples/sub-account-rd.ts <cl_…> <label> [amount of RD to move in from the wallet]');
  process.exit(1);
}

const hevn = Hevn.connect({ key: DeveloperKey.fromEnv(), email: process.env.HEVN_EMAIL ?? '' });
const client = hevn.actingAs(clientId);

try {
  // A sub account holds one token, chosen when it is opened and never changed: USDC unless asset says RD.
  const account = await client.accounts.create({ kind: 'sub', label, asset: 'RD' });
  console.log('account', account.accountId, account.kind, account.asset, account.address, account.label ?? '');

  // Bank details follow the token: an RD sub account takes the products that settle in RD, a USDC one those in USDC.
  const { rails } = await client.banks.list();
  const product = rails.find((rail) => rail.supportedAccounts.includes('RD'))?.product;
  if (product) {
    const requested = await client.banks.open({ product, accountId: account.accountId });
    console.log('rail', requested.product, requested.status ?? '-', 'delivers to', requested.accountId);
    for (const blocker of requested.blockers) console.log('waits on', blocker.code, blocker.message);
  }

  // A move stays in the token: RD from the wallet's RD account into the RD sub account, one for one.
  // RD <-> USDC is a swap between the wallet's own accounts, never a move into a sub account of the other token.
  if (amount) {
    const moved = await client.swaps.send(
      { sourceAccount: 'RD', destinationAccount: account.accountId, amount },
      { debit: { token: 'RD', amount } },
      { idempotencyKey: `example-rd-move-${randomUUID()}` },
    );
    console.log('moved in', moved.prepared.id, moved.receipt.status, moved.receipt.transactionHash ?? '');
  }

  const balance = await client.clients.balance();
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
