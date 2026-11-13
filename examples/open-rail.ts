import { DeveloperKey, Hevn, pollUntil } from '../src/index.ts';

const [clientId, product = 'eu'] = process.argv.slice(2);
if (!clientId) {
  console.error('usage: node examples/open-rail.ts <cl_…> [product]');
  process.exit(1);
}

const hevn = Hevn.connect({ key: DeveloperKey.fromEnv(), email: process.env.HEVN_EMAIL ?? '' });
const client = hevn.actingAs(clientId);

// A receiving account is addressed by its region product (eu, us, uk, …): one per client and product.
const offered = await client.banks.get(product);
console.log('product', offered.product, offered.currency, offered.method, 'credited as', offered.railCurrency, `${offered.feeBps}bps`);

// Requesting never refuses over unmet prerequisites: the record stays preparing and lists what it waits on.
const requested = await client.banks.open({ product });
if (requested.blockers.length) {
  console.error('rail waits on:', requested.blockers.map((b) => `${b.code} (${b.message})`).join(', '));
  process.exit(2);
}

// In production review takes hours to days; the sandbox activates the rail at once.
const opened = await pollUntil(
  () => client.banks.get(product),
  (r) => r.status !== 'preparing',
);
console.log('rail', opened.product, opened.status, opened.id);
console.log('pay to', opened.requisites?.holder.businessName, JSON.stringify(opened.requisites?.fields), opened.requisites?.bankName);
