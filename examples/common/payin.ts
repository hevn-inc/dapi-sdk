import { pollUntil, type PayinStatus } from '../../src/index.ts';
import { Example } from '../env.ts';

const [ref, amount = '1', currency = 'USD', rail = 'ach'] = process.argv.slice(2);
const hevn = Example.hevn();
const account = Example.account(hevn, ref);

await Example.run(async () => {
  const quote = await account.payins.quote({ amount: Number(amount), currency, rail });
  console.log('payin quote', quote.quoteId, `${quote.fromAmount} ${quote.fromCurrency} -> ${quote.toAmount} ${quote.toCurrency}`);
  const submitted = await account.payins.submit(quote.quoteId);
  console.log('instructions', submitted.paymentInstructions);
  if (hevn.environment.name !== 'sandbox') return;
  await account.sandbox.completePayin(quote.quoteId);
  const done = await pollUntil(
    () => account.payins.status<PayinStatus>(quote.quoteId),
    (status) => ['completed', 'failed', 'refunded', 'expired', 'cancelled'].includes(status.stage),
    { deadlineMs: 120_000 },
  );
  console.log('payin', done.stage, done.amountOut ?? '', done.transactionId ?? '');
});
