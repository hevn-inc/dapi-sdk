import { Example } from '../env.ts';

const [accountId, amount, other] = process.argv.slice(2);
if (!accountId || !amount) Example.usage('node examples/sub-accounts/move.ts <accountId> <amount> [accountId of another sub account]');

const { own } = Example.hevn();

await Example.run(async () => {
  const value = Number(amount);
  const out = await own.swaps.send({ from: accountId, to: 'hevn', amount: value });
  console.log('moved to main wallet', out.quote.quoteId, out.receipt.status);
  const back = await own.swaps.send({ from: 'hevn', to: accountId, amount: value });
  console.log('moved back', back.quote.quoteId, back.receipt.status);
  if (other) {
    const between = await own.swaps.send({ from: accountId, to: other, amount: value });
    console.log('moved to', other, between.quote.quoteId, between.receipt.status);
  }
  for (const row of await own.accounts.list()) console.log('balance', row.id, row.account, row.balance);
});
