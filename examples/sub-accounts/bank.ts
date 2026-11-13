import { DeveloperKey, Hevn, HevnApiError } from '../../src/index.ts';

const [label, product = 'us'] = process.argv.slice(2);
if (!label) {
  console.error('usage: node examples/sub-accounts/bank.ts <label> [product]');
  process.exit(1);
}

const { own } = new Hevn({ key: DeveloperKey.fromEnv(), email: process.env.HEVN_EMAIL ?? '' });

try {
  // One sub account per customer inside your own account. Its address takes on-chain deposits at once, before anything was ever sent from it.
  const account = await own.accounts.open({ label });
  console.log('account', account.accountId, account.label ?? '', 'deposit address', account.address, 'on', account.chain);

  // The customer's own account details: deposits to them are delivered to this sub account, not to your main wallet.
  // One virtual account per product and account, so the request is safe to repeat.
  const requested = await own.banks.open({ product, accountId: account.accountId });
  console.log('rail', requested.product, requested.status ?? '-', requested.id ?? '-', 'delivers to', requested.accountId);
  for (const blocker of requested.blockers) console.log('waits on', blocker.code, blocker.message);

  // The product is the path key; accountId picks the virtual account of this sub account rather than the main wallet's.
  const bound = await own.banks.get(product, { accountId: account.accountId });
  console.log('pay to', JSON.stringify(bound.requisites?.fields ?? {}), bound.requisites?.bankName ?? '', bound.requisites?.paymentReference ?? '');

  // An on-chain payin from another network is delivered to the same address. A sub account needs no refundAddress.
  // The sandbox has no cross-chain route, so this part is for production.
  if (own.hevn.environment.name === 'production') {
    const payin = await own.payins.create({ amount: '5.00', currency: 'USDC', originChainId: 'arb', destinationAccount: account.accountId });
    const instructions = await own.payins.instructions(payin.id);
    console.log('or send', instructions.amount, instructions.currency, 'to', instructions.address, 'on', instructions.chainId);
  }

  // The ledger of the sub account: its deposits, payouts and moves, each row carrying its accountId.
  const { items } = await own.transactions.list({ accountId: account.accountId, limit: 20 });
  for (const row of items) console.log('row', row.id, row.type, row.status, row.isIncome ? 'in' : 'out', row.to?.amount ?? '', row.to?.currency ?? '');
} catch (error) {
  // Only products that deliver to an address can be opened on a sub account; the others answer account_destination_unsupported.
  if (!(error instanceof HevnApiError)) throw error;
  console.error('virtual account refused:', error.status, error.code, error.message);
  process.exit(2);
}
