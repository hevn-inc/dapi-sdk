import { join } from 'node:path';

import { Example } from '../env.ts';

const [ref, out = '.'] = process.argv.slice(2);
const hevn = Example.hevn();
const account = Example.account(hevn, ref);

await Example.run(async () => {
  const limit = 50;
  let count = 0;
  const totals = new Map<string, number>();
  for (let offset = 0; ; offset += limit) {
    const page = await account.transactions.list({ limit, offset });
    for (const row of page.transactions) {
      count += 1;
      const side = row.isIncome ? (row.to ?? row.from) : (row.from ?? row.to);
      const currency = side?.currency ?? 'unknown';
      totals.set(currency, (totals.get(currency) ?? 0) + (row.isIncome ? 1 : -1) * Number(side?.amount ?? 0));
    }
    if (page.transactions.length < limit) break;
  }
  console.log('rows', count, Object.fromEntries([...totals].map(([currency, sum]) => [currency, sum.toFixed(2)])));
  console.log('csv', await account.transactions.export({ format: 'csv' }, join(out, 'transactions.csv')));
});
