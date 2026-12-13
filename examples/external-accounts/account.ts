import { type AccountChain } from '../../src/index.ts';
import { Example } from '../env.ts';

const [ref, address, chain = 'base', label = 'Treasury', after = 'keep'] = process.argv.slice(2);
if (!ref || !address) Example.usage('node examples/external-accounts/account.ts <own|cl_…> <address> [chain] [label] [keep|archive]');

const hevn = Example.hevn();
const account = Example.account(hevn, ref);

await Example.run(async () => {
  const registered = await account.accounts.register({ chain: chain as AccountChain, address, label });
  console.log('external account', registered.id, registered.account, registered.chain, registered.address);
  for (const row of await account.accounts.list()) console.log('account', row.id, row.account, row.balance, row.label ?? '');
  if (after === 'archive') {
    await account.accounts.archive(registered.id);
    console.log('archived', registered.id);
  }
});
