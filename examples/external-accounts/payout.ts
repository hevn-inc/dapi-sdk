import { pollUntil } from '../../src/index.ts';
import { Example } from '../env.ts';

const [ref, accountId, contactId, amount, bankAccountId] = process.argv.slice(2);
if (!ref || !accountId || !contactId || !amount) {
  Example.usage('node examples/external-accounts/payout.ts <own|cl_…> <accountId> <contactId> <amount> [bankAccountId]');
}

const hevn = Example.hevn();
const account = Example.account(hevn, ref);

await Example.run(async () => {
  const source = await account.accounts.get(accountId);
  if (!source.address) Example.usage(`${accountId} has no address`);
  const { quote, funding } = await account.payouts.fromWallet(
    { contactId, amount: Number(amount), sourceAccount: accountId, bankAccountId },
    { transfer: { from: source.address } },
  );
  console.log('payout', quote.quoteId, `${quote.fromAmount} ${quote.fromCurrency} -> ${quote.toAmount} ${quote.toCurrency}`);
  console.log(
    `send ${funding.amountAtomic} units of ${funding.tokenAddress} (chain ${funding.chainId}) from ${funding.fromAddress} to ${funding.toAddress} before ${funding.expiresAt}`,
  );
  const funded = await pollUntil(
    () => account.payouts.funding(quote.quoteId),
    (state) => state.status !== 'awaiting',
    { deadlineMs: 15 * 60_000, firstMs: 10_000, capMs: 30_000 },
  );
  console.log('funding', funded.status, funded.fundedTxHash ?? '');
});
