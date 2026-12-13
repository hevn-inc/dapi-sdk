import { Example } from '../env.ts';

const [redirectUri, code] = process.argv.slice(2);
if (!redirectUri) Example.usage('node examples/connect/link.ts <redirectUri> [code]');

const hevn = Example.hevn();

await Example.run(async () => {
  if (!code) {
    const session = await hevn.connect.session({ action: 'link', redirectUri });
    console.log('open in the sign-in window', session.url, 'until', session.expiresAt);
    return;
  }
  const linked = await hevn.connect.link(code);
  console.log('linked', linked.id, linked.status, linked.baseSmartWallet ?? '');
  const { accounts } = await hevn.connect.client(linked.id).balance();
  for (const row of accounts) console.log('balance', row.account, row.balance);
});
