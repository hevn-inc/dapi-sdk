import { randomUUID } from 'node:crypto';

import { DeveloperKey, Hevn, HevnApiError, IntentRefused, pollUntil, type Hex } from '../src/index.ts';

const [clientId, accountId, contactId, amount] = process.argv.slice(2);
if (!clientId || !accountId || !contactId || !amount) {
  console.error('usage: node examples/external-account-payout.ts <cl_…> <acc_…> <ct_…> <amount>');
  process.exit(1);
}

const hevn = Hevn.connect({ key: DeveloperKey.fromEnv(), email: process.env.HEVN_EMAIL ?? '' });
const client = hevn.actingAs(clientId);

// Only an account on Base can fund a payout: it pays USDC by sending the transfer itself.
const account = await client.accounts.get(accountId);
console.log('paying from', account.accountId, account.chain, account.address, 'USDC', account.balance);

try {
  // Nothing is signed with HEVN here. The SDK checks the instruction instead: chain, token contract, sender and amount.
  const { prepared, transfer } = await client.payouts.send(
    { contactId, amount, sourceAccount: account.accountId },
    { transfer: { from: account.address as Hex, amount }, quote: { fromAmount: amount } },
    { idempotencyKey: `example-wallet-payout-${randomUUID()}` },
  );
  console.log('payout', prepared.id, prepared.status, prepared.authorization, `${prepared.quote?.toAmount} ${prepared.quote?.toCurrency}`);
  if (!transfer) {
    console.log('already funded');
    process.exit(0);
  }

  // The wallet behind the account sends exactly this ERC-20 transfer, from this address, before it expires.
  console.log('send', transfer.amount, transfer.token, `(${transfer.amountAtomic} units of ${transfer.tokenAddress})`);
  console.log('from', transfer.fromAddress, 'to', transfer.toAddress, 'on chain', transfer.chainId, 'until', transfer.expiresAt);

  // There is no confirm call: the payout moves on once the transfer is seen on chain, and is canceled when it never comes.
  const funded = await pollUntil(
    () => client.payouts.get(prepared.id),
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
