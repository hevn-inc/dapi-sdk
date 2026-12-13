import { pollUntil, Hevn } from '../../src/index.ts';
import { Example } from '../env.ts';

const [clientId, contactId, amount, redirectUri] = process.argv.slice(2);
if (!clientId || !contactId || !amount || !redirectUri) Example.usage('node examples/connect/payout.ts <cl_…> <contactId> <amount> <redirectUri>');

const hevn = Example.hevn();
const client = hevn.connect.client(clientId);

await Example.run(async () => {
  const { quote, submission } = await client.payouts.book({ contactId, amount: Number(amount), paymentReference: 'example-connect' });
  console.log('booked', quote.quoteId, `${quote.fromAmount} ${quote.fromCurrency} -> ${quote.toAmount} ${quote.toCurrency}`, submission.status);
  const session = await client.payouts.signSession(quote.quoteId, redirectUri);
  console.log('the holder approves it at', session.url);
  const settled = await pollUntil(
    () => client.payouts.status(quote.quoteId),
    (status) => Hevn.FINAL_STATUSES.has(status.status),
    { deadlineMs: 10 * 60_000, firstMs: 5_000 },
  );
  console.log('payout', settled.status, settled.transactionId ?? '');
});
