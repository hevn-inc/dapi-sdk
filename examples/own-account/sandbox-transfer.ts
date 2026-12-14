import { randomUUID } from 'node:crypto';

import { Decimal } from '../../src/index.ts';
import { Example } from '../env.ts';

const [address, amount = '0.10'] = process.argv.slice(2);
if (!address) Example.usage('node examples/own-account/sandbox-transfer.ts <0xaddress> [amount]');

const hevn = Example.hevn();
const { own } = hevn;

await Example.run(async () => {
  const { accounts } = await own.balance();
  const usdc = accounts.find((row) => row.account === 'base_smart_wallet/USDC');
  if (!usdc || Decimal.compare(usdc.balance, amount) < 0) {
    const credit = await own.sandbox.faucet({ amount: '1', token: 'USDC' }, { idempotencyKey: `example-faucet-${randomUUID()}` });
    console.log('faucet', credit.status, credit.amount, credit.txHash ?? '');
  }
  const contact = await own.contacts.create({ name: `Wallet ${address.slice(0, 8)}`, crypto: { chain: 'base', token: 'USDC', address } });
  const { quote, receipt } = await own.payouts.send({ contactId: contact.id, amount: Number(amount) }, { debit: { token: 'USDC' } });
  console.log('payout', quote.quoteId, receipt.status, receipt.transfer?.destinationTxHash ?? '');
});
