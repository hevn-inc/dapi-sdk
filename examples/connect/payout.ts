import { randomUUID } from 'node:crypto';

import { DeveloperKey, Hevn, HevnApiError, IntentRefused, pollUntil } from '../../src/index.ts';

const [clientId, contactId, amount, redirectUri] = process.argv.slice(2);
if (!clientId || !contactId || !amount || !redirectUri) {
  console.error('usage: node examples/connect/payout.ts <cl_…> <ct_…> <amount> <redirectUri>');
  process.exit(1);
}

const hevn = new Hevn({ key: DeveloperKey.fromEnv(), email: process.env.HEVN_EMAIL ?? '' });
const client = hevn.connect.client(clientId);

try {
  // You book the payout; the developer key signs nothing. It waits for its holder: authorization "client", no approval.
  const payout = await client.payouts.book({ contactId, amount }, { idempotencyKey: `example-connect-payout-${randomUUID()}` });
  console.log('payout', payout.id, payout.status, payout.authorization, `${payout.quote?.fromAmount} -> ${payout.quote?.toAmount} ${payout.quote?.toCurrency}`);

  // The holder approves it in the sign-in window: your browser opens this URL with HevnConnect.sign(url).
  const signing = await hevn.connect.session({ action: 'sign', payoutId: payout.id, redirectUri });
  console.log('open', signing.url);

  // Do not act on the redirect: poll the payout. A session lasts ten minutes; a new one can be made for the same payout.
  const signed = await pollUntil(
    () => client.payouts.get(payout.id),
    (seen) => seen.status !== 'awaitingSignature',
    { deadlineMs: Date.parse(signing.expiresAt) - Date.now(), firstMs: 5_000, capMs: 15_000 },
  );
  console.log('payout status', signed.status, signed.transactionHash ?? '');
} catch (error) {
  if (error instanceof IntentRefused) {
    console.error('not a holder-signed payout:', error.code, error.message);
    process.exit(2);
  }
  // A payout from FDIC_USD answers payout_not_fundable (holder_signature_unsupported): pay from USDC or EURC.
  if (!(error instanceof HevnApiError)) throw error;
  console.error('payout refused:', error.status, error.code, error.message);
  process.exit(2);
}
