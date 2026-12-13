import { HexCheck } from '../../src/index.ts';
import { Example } from '../env.ts';

const [accountId, contactId, amount, extra] = process.argv.slice(2);
if (!accountId || !contactId || !amount) Example.usage('node examples/sub-accounts/payout.ts <accountId> <contactId> <amount> [bankAccountId|0xrecipient]');

const { own } = Example.hevn();

await Example.run(async () => {
  const sub = await own.accounts.sub(accountId);
  const recipient = HexCheck.isAddress(extra) ? extra : undefined;
  const { quote, receipt } = await own.payouts.send(
    { contactId, amount: Number(amount), sourceAccount: sub.id, bankAccountId: recipient ? undefined : extra },
    { debit: { from: sub.address, ...(recipient ? { address: recipient } : {}) } },
  );
  console.log('payout', quote.quoteId, 'from', sub.address, receipt.status);
});
