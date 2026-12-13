import { Example } from '../env.ts';

const labels = process.argv.slice(2);
if (!labels.length) Example.usage('node examples/sub-accounts/open.ts <label> [label …]');

const { own } = Example.hevn();

await Example.run(async () => {
  for (const label of labels) {
    const opened = await own.accounts.open({ label });
    console.log('sub account', label, opened.id, opened.account, opened.address);
  }
  for (const row of await own.accounts.list()) console.log('account', row.id, row.account, row.balance, row.label ?? '');
});
