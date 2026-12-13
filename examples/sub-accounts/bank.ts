import { Example } from '../env.ts';

const [label, product = 'us'] = process.argv.slice(2);
if (!label) Example.usage('node examples/sub-accounts/bank.ts <label> [product]');

const { own } = Example.hevn();

await Example.run(async () => {
  const sub = await own.accounts.open({ label });
  console.log('sub account', sub.id, sub.address);
  const requested = await own.banks.open({ product, accountId: sub.id });
  console.log('virtual account', product, requested.bank?.status ?? 'requested', requested.bank?.requisites ?? '');
  for (const blocker of requested.blockers) console.log('waits on', blocker.code);
  const { transactions } = await own.transactions.list({ accountId: sub.id, limit: 10 });
  for (const row of transactions) console.log('ledger', row.id, row.status, row.type ?? '');
});
