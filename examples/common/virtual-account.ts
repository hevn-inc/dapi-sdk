import { Example } from '../env.ts';

const [ref, product = 'eu'] = process.argv.slice(2);
const hevn = Example.hevn();
const account = Example.account(hevn, ref);

await Example.run(async () => {
  const requested = await account.banks.open({ product });
  if (requested.blockers.length) {
    for (const blocker of requested.blockers) console.log('waits on', blocker.code, blocker.url ?? '');
    if (requested.kycUrl) console.log('verification at', requested.kycUrl);
  }
  const bank = requested.bank;
  console.log('virtual account', product, bank?.status ?? 'requested', bank?.id ?? '');
  if (bank?.requisites) console.log('account details', bank.requisites);
});
