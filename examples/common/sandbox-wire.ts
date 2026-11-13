import { randomUUID } from 'node:crypto';

import { DeveloperKey, Hevn } from '../../src/index.ts';

const [target, amount = '0.30', currency = 'EUR', method = 'sepa'] = process.argv.slice(2);
if (!target) {
  console.error('usage: node examples/common/sandbox-wire.ts <own|cl_…> [amount] [currency] [method]');
  process.exit(1);
}

const hevn = new Hevn({ key: DeveloperKey.fromEnv(), email: process.env.HEVN_EMAIL ?? '' });
// 'own' is your integrator account; a cl_… id is a client of either integration.
const account = target === 'own' ? hevn.own : hevn.clients.client(target);

// The account details of an active virtual account stay live: anyone can wire to them without a quote.
const { rails } = await account.banks.list();
const bank = rails.find((r) => r.currency === currency && r.method === method && r.status === 'active');
if (!bank?.id) throw new Error(`${target} has no active ${currency} ${method} virtual account; run virtual-account.ts first`);

// The sandbox plays the payer's bank: an unsolicited transfer into those account details.
const reference = `INV-${randomUUID().slice(0, 8)}`;
const credit = await account.sandbox.deposit(
  { bankId: bank.id, amount, remitter: 'ACME GmbH', paymentReference: reference },
  { idempotencyKey: `wire-${reference}` },
);
console.log('wire', reference, credit.status, credit.credited, credit.token, credit.transactionId);
