import { Example } from '../env.ts';

const [ref, amount = '0.50'] = process.argv.slice(2);
const hevn = Example.hevn();
const account = Example.account(hevn, ref);

await Example.run(async () => {
  const { banks } = await account.banks.list();
  const bank = banks.find((candidate) => candidate.status === 'active' && candidate.id);
  if (!bank?.id) Example.usage('the account needs an active virtual account: run examples/common/virtual-account.ts first');
  const credit = await account.sandbox.deposit({ amount, bankId: bank.id, remitter: 'Example Payer Ltd' });
  console.log('wire', credit.status, credit.amount, credit.currency, 'into', bank.product, bank.id, credit.transactionId ?? '');
});
