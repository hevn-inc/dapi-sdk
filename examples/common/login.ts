import { DeveloperKey, Hevn } from '../../src/index.ts';

const key = DeveloperKey.fromEnv();
const hevn = new Hevn({ key, email: process.env.HEVN_EMAIL ?? '' });

console.log('developer key', key.fingerprint);
const tokens = await hevn.login();
console.log('session for', tokens.userId, 'expires in', tokens.expiresIn, 's');

// hevn.own is your integrator account; no id to look up, the session knows it.
console.log('own account', await hevn.own.profile());
console.log('clients', (await hevn.clients.list({ limit: 5 })).items);
