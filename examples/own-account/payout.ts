import { type Hex } from '../../src/index.ts';
import { Example } from '../env.ts';

const [contactId, amount, address] = process.argv.slice(2);
if (!contactId || !amount) Example.usage('node examples/own-account/payout.ts <contactId> <amount> [0xrecipient]');

const hevn = Example.hevn();

await Example.run(async () => {
  const { quote, receipt } = await hevn.own.payouts.send(
    { contactId, amount: Number(amount), paymentReference: 'example-payout' },
    { debit: address ? { address: address as Hex } : {}, quote: { fromAmount: amount } },
  );
  console.log('payout', quote.quoteId, receipt.status, receipt.transfer?.destinationTxHash ?? receipt.userOperationHash ?? '');
});
