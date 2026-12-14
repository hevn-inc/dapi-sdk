import { existsSync, readFileSync, writeFileSync } from 'node:fs';

import { Hevn } from '../../src/index.ts';
import { Example } from '../env.ts';

const [runId, amount = '0.10'] = process.argv.slice(2);
if (!runId) Example.usage('node examples/own-account/payroll.ts <run-id> [amount]');

const CONTRACTORS = [
  { name: 'Contractor A', address: '0x000000000000000000000000000000000000dEaD' },
  { name: 'Contractor B', address: '0x1111111111111111111111111111111111111111' },
];

class PayrollRun {
  readonly file: string;
  readonly quotes: Record<string, string>;

  constructor(id: string) {
    this.file = `.payroll-${id.replace(/[^A-Za-z0-9_-]/g, '_')}.json`;
    this.quotes = existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : {};
  }

  remember(name: string, quoteId: string): void {
    this.quotes[name] = quoteId;
    writeFileSync(this.file, JSON.stringify(this.quotes, null, 2));
  }
}

const hevn = Example.hevn();
const { own } = hevn;
const run = new PayrollRun(runId);

await Example.run(async () => {
  for (const contractor of CONTRACTORS) {
    const earlier = run.quotes[contractor.name];
    if (earlier) {
      const status = await own.payouts.status(earlier);
      if (!['failed', 'expired', 'canceled', 'cancelled'].includes(status.status)) {
        console.log('already paid', contractor.name, earlier, status.status);
        continue;
      }
    }
    const contact = await own.contacts.create({ name: contractor.name, crypto: { chain: 'base', token: 'USDC', address: contractor.address } });
    const { quote, submission } = await own.payouts.book({ contactId: contact.id, amount: Number(amount), paymentReference: `${runId}-${contractor.name}` });
    run.remember(contractor.name, quote.quoteId);
    const { receipt } = await own.payouts.fund(quote, submission, 'USDC', { debit: { token: 'USDC', amount } });
    console.log('paid', contractor.name, quote.quoteId, receipt.status, Hevn.FINAL_STATUSES.has(receipt.status) ? '' : '(still settling)');
  }
});
