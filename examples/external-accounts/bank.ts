import { Example } from '../env.ts';

const [ref, accountId, product = 'us'] = process.argv.slice(2);
if (!ref || !accountId) Example.usage('node examples/external-accounts/bank.ts <own|cl_…> <accountId> [product]');

const hevn = Example.hevn();
const account = Example.account(hevn, ref);

await Example.run(async () => {
  const requested = await account.banks.open({ product, accountId });
  console.log('virtual account', product, requested.bank?.status ?? 'requested', 'delivers to', accountId);
  for (const blocker of requested.blockers) console.log('waits on', blocker.code);
  const { transactions } = await account.transactions.list({ accountId, limit: 10 });
  for (const row of transactions) console.log('ledger', row.id, row.status, row.type ?? '', row.createdAt ?? '');
});
