import { Example } from '../env.ts';

const hevn = Example.hevn();

await Example.run(async () => {
  const me = await hevn.own.profile();
  console.log('account', me.id, me.email, me.isBusiness ? 'business' : 'individual', me.verifiedAt ? `verified ${me.verifiedAt}` : 'not verified');
  console.log('signing key', hevn.signingKey?.fingerprint ?? 'none: payouts are filed as transfer requests');
  const { accounts, wallets } = await hevn.own.balance();
  for (const row of accounts) console.log('balance', row.account, row.balance, row.label ?? '', row.address ?? '');
  for (const wallet of wallets ?? []) console.log('wallet', wallet.walletType, wallet.accountId, wallet.balanceByToken);
  const clients = await hevn.clients.list({ limit: 5 }).catch(() => null);
  if (clients) for (const client of clients.items) console.log('client', client.id, client.status, client.name ?? '');
});
