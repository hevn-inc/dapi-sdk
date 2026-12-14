import { Example } from '../env.ts';

const [label, amount = '1'] = process.argv.slice(2);
if (!label) Example.usage('node examples/sub-accounts/rd.ts <label> [amount]');

const hevn = Example.hevn();
const { own } = hevn;

await Example.run(async () => {
  if (hevn.environment.name === 'sandbox') console.log('the sandbox issues no RD; this runs in production');
  const sub = await own.accounts.open({ label, asset: 'RD' });
  console.log('RD sub account', sub.id, sub.address);
  const requested = await own.banks.open({ product: 'us', accountId: sub.id });
  console.log(
    'virtual account',
    requested.bank?.status ?? 'requested',
    requested.blockers.map((blocker) => blocker.code),
  );
  const moved = await own.swaps.send({ from: 'hevn', to: sub.id, amount: Number(amount) });
  console.log('moved RD', moved.quote.quoteId, moved.receipt.status);
});
