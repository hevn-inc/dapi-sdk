import { randomUUID } from 'node:crypto';

import { DeveloperKey, Hevn, HevnApiError, pollUntil } from '../../src/index.ts';

const [amount = '0.20', outcome = 'settled'] = process.argv.slice(2);
if (outcome !== 'settled' && outcome !== 'refunded' && outcome !== 'failed') {
  console.error('usage: node examples/own-account/bank-payout.ts [amount] [settled|refunded|failed]');
  process.exit(1);
}

const hevn = new Hevn({ key: DeveloperKey.fromEnv(), email: process.env.HEVN_EMAIL ?? '' });
const { own } = hevn;

// A bank contact carries the beneficiary's account details and a complete postal address. The same details give the same contact.
const contact = await own.contacts.create({
  name: 'Ardenne Fabrication SARL',
  bank: {
    method: 'sepa',
    currency: 'EUR',
    fields: { iban: 'FR7630006000011234567890189' },
    holder: { type: 'business', businessName: 'Ardenne Fabrication SARL' },
    bankName: 'BNP Paribas',
  },
  address: { country: 'FR', city: 'Lyon', streetAddress: '12 Rue Garibaldi', zip: '69006' },
});

// What paying this contact would cost, and anything that would refuse it.
const capabilities = await own.contacts.capabilities(contact.id, { amount });
for (const option of capabilities.options ?? []) {
  console.log(
    'option',
    option.method,
    option.currency,
    'min',
    option.minAmount,
    'fee',
    `${option.feeBps ?? 0}bps+${option.fixedFee ?? '0'}`,
    (option.blockers ?? []).map((b) => b.code).join(',') || 'ok',
  );
}
if (!capabilities.available) process.exit(2);

// A payout to a bank contact names the bank account it goes through: the bankId of the option, a virtual account of your main wallet.
const bankId = capabilities.options?.find((option) => option.available && option.bankId)?.bankId;
if (!bankId) {
  console.error('no active virtual account can pay this contact; open one with examples/common/virtual-account.ts own eu');
  process.exit(2);
}

// One call quotes and books the payout from your own main wallet; the SDK checks the debit it echoes before signing.
const { prepared, receipt } = await own.payouts.send(
  { contactId: contact.id, amount, bankId, paymentReference: 'INV-2026-114' },
  { debit: { token: 'USDC', amount } },
  { idempotencyKey: `bank-payout-${randomUUID()}` },
);
console.log('payout', prepared.id, receipt.status, receipt.transactionHash ?? '');

// The sandbox partner settles nothing on its own: move the payout as the bank would. Until the signed debit is
// seen on chain the move answers payout_not_fundable, and a refund answers 202 until the money is back; both just repeat.
const move = async () => {
  try {
    return await own.sandbox.payoutStatus(prepared.id, { status: outcome });
  } catch (error) {
    if (error instanceof HevnApiError && error.code === 'payout_not_fundable') return null;
    throw error;
  }
};
if (hevn.environment.name === 'sandbox') {
  await pollUntil(move, (moved) => moved !== null && (outcome !== 'refunded' || Boolean(moved.refundTxHash)), {
    deadlineMs: 180_000,
    firstMs: 5_000,
    capMs: 15_000,
  });
}
const payout = await own.payouts.get(prepared.id);
console.log('payout status', payout.status, payout.quote?.toAmount ?? '', payout.quote?.toCurrency ?? '');
