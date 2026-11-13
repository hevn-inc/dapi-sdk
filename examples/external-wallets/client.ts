import { DeveloperKey, Hevn, HevnApiError, pollUntil, type AccountChain } from '../../src/index.ts';

const [name, email, address, chain = 'base', phone] = process.argv.slice(2);
if (!name || !email || !address) {
  console.error('usage: node examples/external-wallets/client.ts <legal name> <email> <wallet address> [base|arb|eth|op|pol|sol] [phone]');
  process.exit(1);
}

const hevn = new Hevn({ key: DeveloperKey.fromEnv(), email: process.env.HEVN_EMAIL ?? '' });

try {
  // A company your backend creates: a profile with no wallet at HEVN. Without an Idempotency-Key HEVN derives one from
  // the body, so repeating the same request answers the same client.
  const created = await hevn.externalWallets.create({ name, email, phone });
  console.log('client', created.id, created.status);
  const client = hevn.externalWallets.client(created.id);

  // The wallet the customer holds becomes an external account. While HEVN reviews the client request the call answers
  // account_not_found; repeat it with the same body.
  const account = await pollUntil(
    async () => {
      try {
        return await client.accounts.register({ chain: chain as AccountChain, address, label: 'Treasury wallet' });
      } catch (error) {
        if (error instanceof HevnApiError && error.code === 'account_not_found') return null;
        throw error;
      }
    },
    (registered) => registered !== null,
    { firstMs: 2_000 },
  );
  console.log('account', account?.accountId, account?.chain, account?.address);

  // The client is ready once it holds an active external account.
  const ready = await pollUntil(
    () => client.profile(),
    (seen) => seen.status !== 'provisioning',
    { firstMs: 2_000 },
  );
  console.log('client', ready.id, ready.status, ready.kybStatus ?? '', ready.failure?.code ?? '');
} catch (error) {
  // Without the grant from HEVN, creating a client answers client_creation_not_enabled.
  if (!(error instanceof HevnApiError)) throw error;
  console.error('client refused:', error.status, error.code, error.message);
  process.exit(2);
}
