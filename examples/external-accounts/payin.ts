import { Example } from '../env.ts';

const [ref, accountId, amount = '1', originChainId = 'base', currency = 'USDC', refundTo] = process.argv.slice(2);
if (!ref || !accountId) Example.usage('node examples/external-accounts/payin.ts <own|cl_…> <accountId> [amount] [chain] [currency] [refundTo]');

const hevn = Example.hevn();
const account = Example.account(hevn, ref);

await Example.run(async () => {
  const quote = await account.payins.quote({ amount: Number(amount), currency, originChainId, destinationAccount: accountId, refundTo });
  console.log('payin quote', quote.quoteId, `${quote.fromAmount} ${quote.fromCurrency} -> ${quote.toAmount} ${quote.toCurrency}`);
  const submitted = await account.payins.submit(quote.quoteId);
  const contract = submitted.executionContract;
  console.log(
    'send',
    contract?.depositAmount ?? quote.fromAmount,
    contract?.depositToken ?? currency,
    'to',
    contract?.depositAddress ?? '',
    'on',
    originChainId,
  );
});
