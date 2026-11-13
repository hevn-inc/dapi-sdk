// Live sandbox: the external-wallets integration end to end through the SDK — a client created through the API, a
// throwaway wallet registered as its external account, KYB, a virtual account that delivers to the wallet, and payouts
// the wallet funds itself: one settled, one refunded.
//
// Prerequisites:
//   - HEVN_KEY_PEM and HEVN_EMAIL of an activated sandbox integrator (environment or ./.env);
//   - HEVN has enabled client creation for it. Without the grant POST /clients answers 403 client_creation_not_enabled
//     and every step skips, unless E2E_EXTERNAL_CLIENT_ID names a client created earlier;
//   - E2E_FUNDER_KEY: the hex private key of a Base Sepolia address that holds a little ETH. It pays the gas of the
//     throwaway wallet (0.0002 ETH a run, more when gas is dear). The USDC the wallet pays out arrives through the
//     emulated bank deposit, because the sandbox faucet refuses an external account; only when that deposit skipped is
//     the missing USDC taken from the funder too. Without the key the scenario still books the payout and verifies
//     its transfer instruction, and the two steps that send the transfer skip.
// Optional: E2E_BASE_RPC_URL (default https://sepolia.base.org), E2E_EXTERNAL_CLIENT_EMAIL (default: one address per integrator).
//
// The client is reused by email across runs, so the sandbox's client count is touched once. Each run registers a
// fresh address on it and archives that account when it ends, which also closes the virtual account opened on it.
// Amounts stay inside the sandbox limits: 1 per bank deposit, at most 1 per payout.
//
// Run: npm run test:e2e:external-wallets
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';

import {
  HevnApiError,
  HexCheck,
  TOKENS,
  pollUntil,
  type ClientAccount,
  type ExternalWalletClient,
  type Hevn,
  type Hex,
  type PayoutRead,
  type Rail,
  type SandboxPayoutMove,
  type WalletFunding,
} from '../../src/index.ts';

import { CustomerWallet } from './wallet.ts';
import { example, field, micro, need, refusal, sandbox, session, setting, settled, type Sandbox } from './harness.ts';

const env = sandbox();
const GAS_WEI = 200_000_000_000_000n;
const SETTLED = '0.20';
const REFUNDED = '0.60'; // kept more than 0.20 away from the other payout: the sandbox attributes returned money by amount

describe('an external-wallet client against the sandbox', { skip: typeof env === 'string' ? env : false, timeout: 1_800_000 }, () => {
  const sbx = env as Sandbox;
  const run = randomUUID().slice(0, 8);
  let hevn: Hevn;
  let usdcContract: Hex;
  let wallet: CustomerWallet;
  let client: ExternalWalletClient | undefined;
  let account: ClientAccount | undefined;
  let bank: Rail | undefined;
  let contactId: string | undefined;
  let funding: WalletFunding | undefined;

  const contact = async (target: ExternalWalletClient) => {
    if (contactId) return contactId;
    const saved = await target.contacts.create({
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
    contactId = saved.id;
    return saved.id;
  };

  const book = (target: ExternalWalletClient, source: ClientAccount, amount: string, step: string) =>
    contact(target).then((id) =>
      target.payouts.book(
        { contactId: id, amount, sourceAccount: source.accountId, bankId: bank?.id ?? undefined, paymentReference: `E2E ${run}` },
        { transfer: { from: wallet.address, amount }, quote: { fromAmount: amount } },
        { idempotencyKey: `e2e-ext-${step}-${run}` },
      ),
    );

  /** Gas for the throwaway wallet from E2E_FUNDER_KEY, and USDC too when the bank deposit did not deliver enough. */
  const fund = async (amountAtomic: bigint): Promise<string | null> => {
    const key = setting('E2E_FUNDER_KEY');
    if (!key) return 'E2E_FUNDER_KEY is not set: nothing pays the gas of the throwaway wallet, so the transfer is not sent';
    const funder = CustomerWallet.fromKey(key, wallet.rpcUrl, wallet.chainId);
    const gas = await wallet.transferBudget(3);
    const needed = gas > GAS_WEI ? gas : GAS_WEI;
    if ((await wallet.eth()) < needed) {
      if ((await funder.eth()) < needed * 2n) return `the funder ${funder.address} holds too little Base Sepolia ETH`;
      await funder.sendEth(wallet.address, needed);
    }
    const missing = amountAtomic - (await wallet.tokens(usdcContract));
    if (missing > 0n) {
      if ((await funder.tokens(usdcContract)) < missing) return `the wallet lacks ${missing} units of USDC and the funder ${funder.address} cannot cover them`;
      await funder.sendTokens(usdcContract, wallet.address, missing);
    }
    return null;
  };

  /** Asks the emulated partner bank to move the payout, until the funding transfer has been matched. */
  const moved = (target: ExternalWalletClient, payoutId: string, status: 'settled' | 'refunded') =>
    pollUntil<SandboxPayoutMove | null>(
      async () => {
        try {
          return await target.sandbox.payoutStatus(payoutId, { status });
        } catch (error) {
          if (error instanceof HevnApiError && error.code === 'payout_not_fundable') return null;
          throw error;
        }
      },
      (seen) => seen !== null && seen.status === status && (status !== 'refunded' || Boolean(seen.refundTxHash)),
      { deadlineMs: 240_000, firstMs: 10_000, capMs: 20_000 },
    );

  const claimed = (target: ExternalWalletClient, payoutId: string) =>
    pollUntil<PayoutRead>(
      () => target.payouts.get(payoutId),
      (seen) => seen.status !== 'awaitingSignature',
      { deadlineMs: 180_000, firstMs: 10_000, capMs: 15_000 },
    );

  before(async () => {
    hevn = session(sbx);
    await hevn.login();
    const { chainId } = hevn.environment;
    usdcContract = TOKENS.USDC!.addresses[chainId]!;
    wallet = CustomerWallet.generate(setting('E2E_BASE_RPC_URL') ?? 'https://sepolia.base.org', chainId);
  });

  after(async () => {
    if (!client) return;
    if (contactId) await client.contacts.remove(contactId).catch(() => undefined);
    if (account) await client.accounts.archive(account.accountId).catch(() => undefined);
    // What the bank deposit delivered and no payout spent goes back to the sandbox treasury it came from.
    try {
      const left = await wallet.tokens(usdcContract);
      if (left > 0n && (await wallet.eth()) >= (await wallet.transferBudget(1))) {
        await wallet.sendTokens(usdcContract, (await client.sandbox.treasury()).address, left);
      }
    } catch (error) {
      console.error(`could not return the USDC left on ${wallet.address} to the sandbox treasury:`, error);
    }
  });

  it('creates the client, or finds the one an earlier run created', async (t) => {
    const named = setting('E2E_EXTERNAL_CLIENT_ID');
    if (named) {
      client = hevn.externalWallets.client(named);
      return;
    }
    const email = setting('E2E_EXTERNAL_CLIENT_EMAIL') ?? `e2e-external-${(await hevn.own.id()).slice(3, 15).toLowerCase()}@hevn-e2e.example`;
    const known = (await hevn.clients.list({ email, limit: 10 })).items.find((seen) => seen.status !== 'failed');
    if (known) {
      client = hevn.externalWallets.client(known.id);
      return;
    }
    try {
      const created = await hevn.externalWallets.create({ name: 'E2E External Wallets LLC', email, phone: '+13125550142' });
      assert.match(created.id, /^cl_/);
      assert.equal(created.status, 'provisioning');
      client = hevn.externalWallets.client(created.id);
    } catch (error) {
      if (!(error instanceof HevnApiError) || error.code !== 'client_creation_not_enabled') throw error;
      t.skip('HEVN has not enabled client creation for this integrator (403 client_creation_not_enabled); ask for the grant or set E2E_EXTERNAL_CLIENT_ID');
    }
  });

  it('registers a throwaway wallet as an external account, after which the client is ready', async (t) => {
    if (!need(t, client, 'no client')) return;
    const target = client;
    const input = { chain: 'base', address: wallet.address, label: `e2e ${run}` } as const;
    const registered = await pollUntil<ClientAccount | null>(
      async () => {
        try {
          return await target.accounts.register(input);
        } catch (error) {
          if (error instanceof HevnApiError && error.code === 'account_not_found') return null;
          throw error;
        }
      },
      (seen) => seen !== null,
      { deadlineMs: 120_000, firstMs: 2_000 },
    ).catch(() => null);
    if (!registered) return t.skip('HEVN is still reviewing the client request (404 account_not_found); run again once it is approved');
    account = registered;

    assert.deepEqual([registered.kind, registered.asset, registered.chain, registered.label], ['external', 'USDC', 'base', input.label]);
    assert.ok(HexCheck.same(registered.address, wallet.address));
    assert.equal((await target.accounts.register(input)).accountId, registered.accountId);
    await assert.rejects(target.accounts.register({ ...input, label: 'another label' }), refusal(409, 'account_address_taken'));
    assert.ok((await target.accounts.list({ limit: 50 })).items.some((row) => row.accountId === registered.accountId));

    const ready = await pollUntil(
      () => target.profile(),
      (seen) => seen.status !== 'provisioning',
      { deadlineMs: 120_000, firstMs: 2_000 },
    );
    assert.equal(ready.status, 'ready');
    assert.equal(ready.baseSmartWallet ?? null, null);
  });

  it('refuses what only the integrator account or a HEVN wallet can do', async (t) => {
    if (!need(t, client, 'no client') || !need(t, account, 'no external account')) return;
    // The typed handle offers none of these; the raw requests show the API's own refusals.
    await assert.rejects(client.post('/client/accounts', { kind: 'sub', label: `e2e ${run}` }), refusal(403, 'account_not_controlled'));
    await assert.rejects(client.sandbox.deposit({ amount: '0.50', accountId: account.accountId }), refusal(409, 'account_destination_unsupported'));
    await assert.rejects(
      client.post('/swaps/preview', { sourceAccount: account.accountId, destinationAccount: 'USDC', amount: '0.10' }),
      refusal(404, 'account_not_found'),
    );
  });

  it('gets its KYB application approved by the sandbox reviewer', async (t) => {
    if (!need(t, client, 'no client') || !need(t, account, 'no external account')) return;
    const kyb = await client.kyb.read<{ status: string }>();
    if (kyb.status === 'approved') return;
    if (kyb.status === 'pending') {
      await client.sandbox.kybStatus({ status: 'approved' });
    } else {
      const out = await example(sbx, 'common/onboard', [client.clientId]);
      assert.equal(field(out, /^kyb document ready (\S+)/m), 'true');
    }
    const decided = await pollUntil(
      () => client!.kyb.read<{ status: string }>(),
      (seen) => seen.status !== 'pending',
    );
    assert.equal(decided.status, 'approved');
  });

  it('opens a virtual account that delivers to the wallet and receives an emulated bank deposit on chain', async (t) => {
    if (!need(t, client, 'no client') || !need(t, account, 'no external account')) return;
    const { accountId } = account;
    const requested = await client.banks.open({ product: 'us', accountId });
    assert.equal(requested.accountId, accountId);
    const opened = await pollUntil<Rail>(
      () => client!.banks.get('us', { accountId }),
      (rail) => rail.status !== 'preparing' || rail.blockers.length > 0,
      { deadlineMs: 120_000, firstMs: 2_000 },
    );
    if (opened.status !== 'active' || !opened.id) {
      return t.skip(`the us virtual account is ${opened.status}: ${opened.blockers.map((blocker) => blocker.code).join(', ') || 'no blockers'}`);
    }
    bank = opened;
    assert.equal(opened.accountId, accountId);

    const onChainBefore = await wallet.tokens(usdcContract);
    const credit = await settled(() =>
      client!.sandbox.deposit(
        { amount: '1.00', bankId: opened.id!, remitter: 'E2E Payer Inc', paymentReference: `e2e-${run}` },
        { idempotencyKey: `e2e-ext-wire-${run}` },
      ),
    );
    assert.deepEqual([credit.status, credit.accountId, credit.token], ['settled', accountId, 'USDC']);
    assert.ok(credit.txHash, 'the credit names the transfer that delivered it');
    const delivered = BigInt(micro(credit.credited));
    assert.ok(delivered > 0n, 'the deposit delivers USDC');

    const onChain = await pollUntil(
      () => wallet.tokens(usdcContract),
      (seen) => seen >= onChainBefore + delivered,
      { deadlineMs: 120_000, firstMs: 2_000 },
    );
    assert.equal(onChain, onChainBefore + delivered, 'the USDC landed on the address of the external account');
    const rows = await client.transactions.list({ accountId, limit: 10 });
    assert.ok(
      rows.items.some((row) => row.isIncome && row.accountId === accountId),
      'the deposit is an income row of the account',
    );
    const seen = await pollUntil(
      () => client!.accounts.get(accountId),
      (read) => micro(read.balance) >= Number(delivered),
      { deadlineMs: 180_000, firstMs: 5_000, capMs: 15_000 },
    );
    assert.ok(seen.syncedAt, 'a read balance carries the time it was read');
  });

  it('books a payout from the wallet and verifies the transfer it must send', async (t) => {
    if (!need(t, client, 'no client') || !need(t, account, 'no external account') || !need(t, bank, 'no virtual account, so no verified client to pay from'))
      return;
    const unnamed = client.payouts.book(
      { contactId: await contact(client), amount: SETTLED, sourceAccount: account.accountId },
      { transfer: { from: wallet.address, amount: SETTLED }, quote: { fromAmount: SETTLED } },
      { idempotencyKey: `e2e-ext-no-bank-${run}` },
    );
    await assert.rejects(unnamed, refusal(422, 'payout_bank_required'));

    funding = await book(client, account, SETTLED, 'settled');
    const { payout, transfer } = funding;

    assert.deepEqual([payout.authorization, payout.status, payout.approval ?? null, payout.debit ?? null], ['wallet', 'awaitingSignature', null, null]);
    assert.ok(transfer, 'a payout that waits for its funding carries the transfer');
    assert.deepEqual([transfer.chainId, transfer.token, transfer.amountAtomic], [hevn.environment.chainId, 'USDC', String(micro(SETTLED))]);
    assert.ok(HexCheck.same(transfer.fromAddress, wallet.address) && HexCheck.same(transfer.tokenAddress, usdcContract));
    assert.ok(HexCheck.same(transfer.toAddress, (await client.sandbox.treasury()).address), 'a sandbox payout is collected by the sandbox treasury');

    const replayed = await book(client, account, SETTLED, 'settled');
    assert.deepEqual([replayed.payout.id, replayed.transfer?.toAddress], [payout.id, transfer.toAddress]);

    // Nothing is signed with the developer key for this payout, and nothing moves it before the transfer is seen.
    const confirm = client.post(`/payouts/${payout.id}/confirm`, { signature: hevn.key.signBytes(Buffer.from(payout.id)), publicKey: hevn.key.publicKey });
    await assert.rejects(
      confirm,
      (error: unknown) => error instanceof HevnApiError && error.status === 400 && error.details.reason === 'funded_by_wallet_transfer',
    );
    await assert.rejects(client.sandbox.payoutStatus(payout.id, { status: 'settled' }), refusal(409, 'payout_not_fundable'));
    await assert.rejects(book(client, account, '1.01', 'over-the-cap'), refusal(422, 'sandbox_amount_limit_exceeded'));
  });

  it('sends the transfer from the customer wallet and sees the payout settle', async (t) => {
    if (!need(t, client, 'no client') || !need(t, account, 'no external account') || !need(t, funding?.transfer, 'no transfer instruction to send')) return;
    const { payout, transfer } = { payout: funding!.payout, transfer: funding!.transfer! };
    const unfunded = await fund(BigInt(transfer.amountAtomic));
    if (unfunded) return t.skip(unfunded);

    const hash = await wallet.send(transfer);
    assert.match(hash, /^0x[0-9a-f]{64}$/);
    assert.notEqual((await claimed(client, payout.id)).status, 'failed');

    const settledMove = await moved(client, payout.id, 'settled');
    assert.equal(settledMove?.accountId, account.accountId);
    const final = await client.payouts.get(payout.id);
    assert.deepEqual([final.status, final.failure ?? null], ['settled', null]);
    assert.equal((await book(client, account, SETTLED, 'settled')).transfer, undefined, 'a replay after funding carries no transfer');
    const rows = await client.transactions.list({ accountId: account.accountId, limit: 20 });
    assert.ok(
      rows.items.some((row) => !row.isIncome && row.accountId === account!.accountId),
      'the payout is an outgoing row of the account',
    );
  });

  it('gets a second payout refunded back to the wallet', async (t) => {
    if (!need(t, client, 'no client') || !need(t, account, 'no external account') || !need(t, bank, 'no virtual account, so no verified client to pay from'))
      return;
    const { payout, transfer } = await book(client, account, REFUNDED, 'refunded');
    if (!need(t, transfer, 'the payout of this run was already funded')) return;
    const unfunded = await fund(BigInt(transfer.amountAtomic));
    if (unfunded) return t.skip(unfunded);

    const before = await wallet.tokens(usdcContract);
    await wallet.send(transfer);
    await claimed(client, payout.id);
    const refund = await moved(client, payout.id, 'refunded');

    assert.ok(refund?.refundTxHash, 'a refund names the transfer that returns the money');
    assert.equal((await client.payouts.get(payout.id)).status, 'refunded');
    const back = await pollUntil(
      () => wallet.tokens(usdcContract),
      (seen) => seen >= before,
      { deadlineMs: 180_000, firstMs: 5_000 },
    );
    assert.equal(back, before, 'the refund returns the full amount to the address that paid');
  });

  it('archives the external account, which closes its virtual account', async (t) => {
    if (!need(t, client, 'no client') || !need(t, account, 'no external account')) return;
    const archived = await client.accounts.archive(account.accountId);
    assert.equal(archived.accountId, account.accountId);
    await assert.rejects(client.accounts.get(account.accountId), refusal(404, 'account_not_found'));
    if (bank) assert.notEqual((await client.banks.list()).rails.find((rail) => rail.id === bank!.id)?.status, 'active');
    account = undefined;
  });
});
