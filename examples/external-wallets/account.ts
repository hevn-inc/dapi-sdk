import { DeveloperKey, Hevn, type AccountChain } from '../../src/index.ts';

const [clientId, address, chain = 'base', label = 'Treasury wallet', then = 'keep'] = process.argv.slice(2);
if (!clientId || !address || !['keep', 'archive'].includes(then)) {
  console.error('usage: node examples/external-wallets/account.ts <cl_…> <address> [base|arb|eth|op|pol|sol] [label] [keep|archive]');
  process.exit(1);
}

const hevn = new Hevn({ key: DeveloperKey.fromEnv(), email: process.env.HEVN_EMAIL ?? '' });
const client = hevn.externalWallets.client(clientId);

// An external account is an address the customer holds: HEVN never signs for it and only reads its USDC balance.
// The same address with the same label answers the same account, so this call is safe to repeat.
const account = await client.accounts.register({ chain: chain as AccountChain, address, label });
console.log('account', account.accountId, account.chain, account.address, account.label ?? '', 'USDC', account.balance);

// Active accounts, oldest first. Each read refreshes a balance older than a minute from the network.
for (let cursor: string | undefined; ; ) {
  const page = await client.accounts.list({ limit: 50, cursor });
  for (const row of page.items) console.log('listed', row.accountId, row.chain, row.address, row.balance, row.syncedAt ?? '-');
  cursor = page.nextCursor ?? undefined;
  if (!cursor) break;
}

// Archiving closes every virtual account opened on it; adding the address again creates a new acc_ id.
if (then === 'archive') {
  const archived = await client.accounts.archive(account.accountId);
  console.log('archived', archived.accountId);
}
