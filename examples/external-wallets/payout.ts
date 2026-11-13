import { randomUUID } from 'node:crypto';

import { DeveloperKey, Hevn, HevnApiError, IntentRefused, pollUntil, type Hex } from '../../src/index.ts';

const [clientId, accountId, bankId, contactId, amount] = process.argv.slice(2);
if (!clientId || !accountId || !bankId || !contactId || !amount) {
  console.error('usage: node examples/external-wallets/payout.ts <cl_…> <acc_…> <bnk_…> <ct_…> <amount>');
  process.exit(1);
}

const hevn = new Hevn({ key: DeveloperKey.fromEnv(), email: process.env.HEVN_EMAIL ?? '' });
const client = hevn.externalWallets.client(clientId);

// Only an account on Base can fund a payout: it pays USDC by sending the transfer itself.
const account = await client.accounts.get(accountId);
console.log('paying from', account.accountId, account.chain, account.address, 'USDC', account.balance);

try {
  // Nothing is signed with the developer key here. The SDK checks the instruction instead: chain, token contract, sender and amount.
  const { payout, transfer } = await client.payouts.book(
    // A bank payout from an account names the bank account opened on that same account: the API refuses another one.
    { contactId, amount, sourceAccount: account.accountId, bankId },
    { transfer: { from: account.address as Hex, amount }, quote: { fromAmount: amount } },
    { idempotencyKey: `example-wallet-payout-${randomUUID()}` },
  );
  console.log('payout', payout.id, payout.status, payout.authorization, `${payout.quote?.toAmount} ${payout.quote?.toCurrency}`);
  if (!transfer) {
    console.log('already funded');
    process.exit(0);
  }

  // The customer's wallet sends exactly this ERC-20 transfer, from this address, before it expires.
  console.log('send', transfer.amount, transfer.token, `(${transfer.amountAtomic} units of ${transfer.tokenAddress})`);
  console.log('from', transfer.fromAddress, 'to', transfer.toAddress, 'on chain', transfer.chainId, 'until', transfer.expiresAt);

  // There is no confirm call: the payout moves on once the transfer is seen on chain, and is canceled when it never comes.
  const funded = await pollUntil(
    () => client.payouts.get(payout.id),
    (seen) => seen.status !== 'awaitingSignature',
    { deadlineMs: Math.max(0, Date.parse(transfer.expiresAt) - Date.now()), firstMs: 5_000, capMs: 15_000 },
  );
  console.log('payout status', funded.status, funded.transactionHash ?? '');
} catch (error) {
  if (error instanceof IntentRefused) {
    console.error('refused to send:', error.code, error.message, error.details);
    process.exit(2);
  }
  if (error instanceof HevnApiError) {
    console.error('payout refused:', error.status, error.code, error.message);
    process.exit(2);
  }
  throw error;
}
