import { DeveloperKey, Hevn, HevnApiError } from '../../src/index.ts';

const [clientId, account, product = 'us'] = process.argv.slice(2);
if (!clientId || !account) {
  console.error('usage: node examples/external-wallets/bank.ts <cl_…> <acc_…> [product]');
  process.exit(1);
}

const hevn = new Hevn({ key: DeveloperKey.fromEnv(), email: process.env.HEVN_EMAIL ?? '' });
const client = hevn.externalWallets.client(clientId);
const accountId = Hevn.accountId(account);

try {
  // A virtual account bound to an external account: deposits are delivered as USDC to that address.
  // One record per client, product and account, so the request is safe to repeat.
  const requested = await client.banks.open({ product, accountId });
  console.log('rail', requested.product, requested.status ?? '-', requested.id ?? '-', 'delivers to', requested.accountId);
  for (const blocker of requested.blockers) console.log('waits on', blocker.code, blocker.message);

  // The product is the path key; accountId picks the record that delivers to this account.
  const bound = await client.banks.get(product, { accountId });
  console.log('pay to', JSON.stringify(bound.requisites?.fields ?? {}), bound.requisites?.bankName ?? '', bound.requisites?.paymentReference ?? '');

  // The ledger keeps the deposits this account received and the payouts it funded under the same accountId.
  const { items } = await client.transactions.list({ accountId, limit: 20 });
  for (const row of items) console.log('row', row.id, row.type, row.status, row.isIncome ? 'in' : 'out', row.to?.amount ?? '', row.to?.currency ?? '');
} catch (error) {
  // Only some products can deliver to an external account; the others answer account_destination_unsupported.
  if (!(error instanceof HevnApiError)) throw error;
  console.error('virtual account refused:', error.status, error.code, error.message);
  process.exit(2);
}
