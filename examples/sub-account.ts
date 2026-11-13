import { DeveloperKey, Hevn, HevnApiError } from '../src/index.ts';

const [clientId, ...labels] = process.argv.slice(2);
if (!clientId || !labels.length) {
  console.error('usage: node examples/sub-account.ts <cl_…> <label> [label …]');
  process.exit(1);
}

const hevn = Hevn.connect({ key: DeveloperKey.fromEnv(), email: process.env.HEVN_EMAIL ?? '' });
const client = hevn.actingAs(clientId);

try {
  // One sub account per end customer: a further wallet of the client on Base, with its own address, balance and ledger.
  // The label is the idempotency anchor: repeating it answers the account that already carries it, so use your customer id.
  for (const label of labels) {
    const account = await client.accounts.create({ kind: 'sub', label });
    console.log('account', account.accountId, account.kind, account.chain, account.address, account.label ?? '', 'USDC', account.balance);
  }

  // The list pages both kinds, oldest first; kind tells a sub account from an external one.
  for (let cursor: string | undefined; ; ) {
    const page = await client.accounts.list({ limit: 50, cursor });
    for (const row of page.items) console.log('listed', row.accountId, row.kind, row.address, row.label ?? '', row.balance, row.syncedAt ?? '-');
    cursor = page.nextCursor ?? undefined;
    if (!cursor) break;
  }

  // The client's balance carries one entry per sub account, named by accountId; the wallet's own entries carry none.
  const balance = await client.clients.balance();
  for (const row of balance.accounts) console.log('balance', row.accountId ?? 'wallet', row.account, row.balance);
  console.log('total', balance.totalUsd, 'USD');
} catch (error) {
  // A client whose wallet is not co-signed answers safe_mode_required. A sub account cannot be archived.
  if (!(error instanceof HevnApiError)) throw error;
  console.error('sub account refused:', error.status, error.code, error.message);
  process.exit(2);
}
