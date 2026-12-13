import { Hevn, pollUntil } from '../../src/index.ts';
import { Example } from '../env.ts';

const [amount = '1.00', outcome = 'settled'] = process.argv.slice(2);
if (!['settled', 'refunded', 'failed'].includes(outcome)) Example.usage('node examples/own-account/bank-payout.ts [amount] [settled|refunded|failed]');

const hevn = Example.hevn();
const { own } = hevn;

await Example.run(async () => {
  const contact = await own.contacts.create({
    name: 'Ardenne Fabrication SARL',
    bank: {
      method: 'sepa',
      currency: 'EUR',
      fields: { iban: 'DE89370400440532013000' },
      holder: { type: 'business', businessName: 'Ardenne Fabrication SARL' },
      bankName: 'Example Bank',
    },
    address: { country: 'FR', city: 'Lyon', streetAddress: '12 Rue Garibaldi', zip: '69006' },
  });
  const capabilities = await own.payouts.capabilities(contact.id, { amount: Number(amount) });
  const option = capabilities.options.find((candidate) => candidate.available && candidate.bankAccountId);
  if (!option) {
    console.log('no route yet', capabilities.blockers);
    return;
  }
  const estimate = await own.payouts.estimate({ amount: Number(amount), rail: String(option.rail ?? 'sepa') });
  console.log('estimate', estimate.amountTo, estimate.currencyTo, 'fee', estimate.fee ?? 0);
  const { quote, receipt } = await own.payouts.send(
    { contactId: contact.id, amount: Number(amount), bankAccountId: option.bankAccountId ?? undefined, paymentReference: 'example-sepa' },
    { quote: { maxFeeAmount: amount } },
    { deadlineMs: 30_000 },
  );
  console.log('payout', quote.quoteId, receipt.status, `${quote.toAmount} ${quote.toCurrency}`);
  if (hevn.environment.name !== 'sandbox') return;
  await own.sandbox.payoutStatus(quote.quoteId, { status: outcome as 'settled' | 'refunded' | 'failed' });
  const final = await pollUntil(
    () => own.payouts.status(quote.quoteId),
    (status) => Hevn.FINAL_STATUSES.has(status.status),
    { deadlineMs: 120_000 },
  );
  console.log('bank payout', final.status, final.transactionId ?? '');
});
