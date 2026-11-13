import { DeveloperKey, Hevn, HevnApiError } from '../../src/index.ts';

const [clientId, account, refundAddress, amount = '5.00', originChainId = 'arb', currency = 'USDC'] = process.argv.slice(2);
if (!clientId || !account || !refundAddress) {
  console.error('usage: node examples/external-wallets/payin.ts <cl_…> <acc_…> <refund address> [amount] [origin chain] [currency]');
  process.exit(1);
}

const hevn = new Hevn({ key: DeveloperKey.fromEnv(), email: process.env.HEVN_EMAIL ?? '' });
const client = hevn.externalWallets.client(clientId);

try {
  // An external account takes an on-chain payin only, delivered as USDC on the account's own network.
  // refundAddress, on the origin chain, gets the money back when the transfer cannot be completed.
  const payin = await client.payins.create({ amount, currency, originChainId, destinationAccount: Hevn.accountId(account), refundAddress });
  const { quote } = payin;
  console.log(
    'quote',
    payin.id,
    `${quote.amount} ${quote.currency} -> ${quote.settlementAmount} ${quote.destinationAccount ?? 'USDC'}`,
    'fee',
    quote.feeAmount ?? '0',
  );
  console.log('delivers to', payin.accountId, 'on', payin.destinationChainId, 'from', payin.originChainId, 'until', payin.expiresAt ?? '-');

  // Hand these to the payer verbatim: the exact amount, to this deposit address, on this chain.
  const instructions = await client.payins.instructions(payin.id);
  console.log('send', instructions.amount, instructions.currency, 'to', instructions.address, 'on', instructions.chainId, 'memo', instructions.memo ?? '-');

  const seen = await client.payins.get(payin.id);
  console.log('payin', seen.id, seen.status);
} catch (error) {
  // A local rail to an external account answers account_destination_unsupported; a missing refundAddress, refund_address_required.
  if (!(error instanceof HevnApiError)) throw error;
  console.error('payin refused:', error.status, error.code, error.message);
  process.exit(2);
}
