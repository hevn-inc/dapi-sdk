import { DeveloperKey, Hevn } from '../../src/index.ts';

const [redirectUri, code] = process.argv.slice(2);
if (!redirectUri) {
  console.error('usage: node examples/connect/link.ts <redirectUri> [code the window returned]');
  process.exit(1);
}

const hevn = new Hevn({ key: DeveloperKey.fromEnv(), email: process.env.HEVN_EMAIL ?? '' });

if (!code) {
  // Your server starts the sign-in window: the browser opens this URL with HevnConnect (@hevn/dapi-sdk/browser).
  // Keep `state` in the visitor's session and match it when the window returns.
  const session = await hevn.connect.session({ action: 'link', redirectUri });
  console.log('open', session.url);
  console.log('state', session.state, 'until', session.expiresAt);
} else {
  // The window returned a one-time code to redirectUri: exchange it on your server for the client the holder linked.
  const linked = await hevn.connect.link(code);
  console.log('client', linked.id, linked.status, linked.name ?? '', linked.baseSmartWallet ?? '');

  // From here the client is addressed by its id. Its wallet belongs to its holder: you read it, they sign for it.
  const balance = await hevn.connect.client(linked.id).balance();
  for (const row of balance.accounts) console.log('balance', row.account, row.balance);
}
