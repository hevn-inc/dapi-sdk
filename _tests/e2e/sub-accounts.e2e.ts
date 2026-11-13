// Live sandbox: sub accounts of the integrator's own account, end to end through the SDK — open, read, fund from the
// faucet and from a virtual account, move, pay out with a co-signed debit, read the ledger, and the refusals.
//
// Prerequisites:
//   - HEVN_KEY_PEM and HEVN_EMAIL of an activated sandbox integrator (environment or ./.env);
//   - its main wallet is protected by co-signing, else opening answers 409 safe_mode_required and every step skips;
//   - for the virtual-account step, the integrator account itself is verified; otherwise that step skips on its blockers.
// Optional: E2E_SUB_LABEL (default "e2e-sub") names the two sub accounts. A sub account cannot be archived, so the run
// reuses the same two by label and sweeps them back into the main wallet when it ends, which also keeps them under the
// faucet's "holds less than 1" rule. Amounts stay inside the sandbox limits: 0.10–1 per credit, at most 1 per payout.
//
// Run: npm run test:e2e:sub-accounts
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';

import { HevnApiError, HexCheck, pollUntil, type AccountId, type Hevn, type Hex, type IntegratorAccount, type Rail, type SubAccount } from '../../src/index.ts';

import { micro, need, refusal, sandbox, session, setting, settled, usdc, usdcChange, type Sandbox } from './harness.ts';

const env = sandbox();
const LABEL = setting('E2E_SUB_LABEL') ?? 'e2e-sub';
const MOVE = '0.10';
const BANK_PAYOUT = '0.20';

describe('sub accounts of the integrator account against the sandbox', { skip: typeof env === 'string' ? env : false, timeout: 1_800_000 }, () => {
  const sbx = env as Sandbox;
  const run = randomUUID().slice(0, 8);
  let hevn: Hevn;
  let own: IntegratorAccount;
  let a: SubAccount | undefined;
  let b: SubAccount | undefined;
  let contactId: string | undefined;
  let bank: Rail | undefined;
  let bankContactId: string | undefined;

  /** What the sub account holds, in micro-units. The read refreshes a balance older than a minute, so a change is waited for. */
  const held = async (accountId: AccountId) => micro((await own.accounts.get(accountId)).balance);
  /** The same from a read made after `since`: a baseline that an earlier run's sweep can no longer be hiding behind. */
  const heldSince = async (accountId: AccountId, since: number) => {
    const read = await pollUntil(
      () => own.accounts.get(accountId),
      (seen) => Date.parse(seen.syncedAt ?? '') >= since,
      { deadlineMs: 120_000, firstMs: 5_000, capMs: 15_000 },
    );
    return micro(read.balance);
  };
  const heldAtLeast = (accountId: AccountId, target: number) =>
    pollUntil(
      () => held(accountId),
      (seen) => seen >= target,
      { deadlineMs: 180_000, firstMs: 5_000, capMs: 15_000 },
    );
  const move = (sourceAccount: 'USDC' | AccountId, destinationAccount: 'USDC' | AccountId, amount: string, step: string) =>
    own.swaps.send({ sourceAccount, destinationAccount, amount }, { debit: { token: 'USDC', amount } }, { idempotencyKey: `e2e-sub-${step}-${run}` });

  before(async () => {
    hevn = session(sbx);
    await hevn.login();
    own = hevn.own;
  });

  after(async () => {
    for (const id of [contactId, bankContactId]) if (id) await own.contacts.remove(id).catch(() => undefined);
    for (const account of [a, b]) {
      if (!account) continue;
      try {
        const left = await heldSince(account.accountId, Date.now());
        if (left > 0) await move(account.accountId, 'USDC', (left / 1e6).toFixed(6), `sweep-${account.accountId.slice(-6)}`);
      } catch (error) {
        console.error(`could not sweep ${account.accountId} back into the main wallet:`, error);
      }
    }
  });

  it('opens a USDC sub account once per label', async (t) => {
    try {
      a = await own.accounts.open({ label: `${LABEL}-a` });
    } catch (error) {
      if (error instanceof HevnApiError && error.code === 'safe_mode_required') return t.skip('the main wallet is not co-signed: 409 safe_mode_required');
      throw error;
    }
    const again = await own.accounts.open({ label: `${LABEL}-a`, asset: 'USDC' });
    b = await own.accounts.open({ label: `${LABEL}-b` });

    assert.deepEqual([a.kind, a.asset, a.chain, a.label], ['sub', 'USDC', 'base', `${LABEL}-a`]);
    assert.ok(HexCheck.isAddress(a.address), a.address);
    assert.equal(again.accountId, a.accountId);
    assert.equal(again.address, a.address);
    assert.notEqual(b.accountId, a.accountId);
    assert.notEqual(b.address.toLowerCase(), a.address.toLowerCase());
    assert.notEqual(a.address.toLowerCase(), (await own.smartWallet()).toLowerCase());
  });

  it('lists and reads them, and carries one balance entry per sub account', async (t) => {
    if (!need(t, a, 'no sub account was opened') || !need(t, b, 'no sub account was opened')) return;
    const listed = new Map<string, string>();
    for (let cursor: string | undefined; ; ) {
      const page = await own.accounts.list({ limit: 50, cursor });
      for (const row of page.items) listed.set(row.accountId, row.kind);
      cursor = page.nextCursor ?? undefined;
      if (!cursor) break;
    }
    assert.deepEqual([listed.get(a.accountId), listed.get(b.accountId)], ['sub', 'sub']);
    assert.equal((await own.accounts.sub(a.accountId)).address, a.address);

    const balance = await own.balance();
    const entry = balance.accounts.find((row) => row.accountId === a!.accountId);
    assert.equal(entry?.account, 'USDC');
    assert.ok(
      balance.accounts.some((row) => row.account === 'USDC' && !row.accountId),
      'the main wallet keeps its own USDC entry',
    );
  });

  // The faucet tops up only while the main wallet and the sub accounts together hold less than 1 USDC. Past that,
  // which is the usual state after an earlier run swept its sub accounts, the sub account is funded by a move.
  it('funds the sub account: from the faucet by accountId, or by a move once the account holds 1 USDC', async (t) => {
    if (!need(t, a, 'no sub account was opened') || !need(t, b, 'no sub account was opened')) return;
    const before = await heldSince(a.accountId, Date.now());
    const idempotencyKey = `e2e-sub-faucet-${run}`;
    try {
      const credit = await settled(() => own.sandbox.deposit({ amount: '0.50', accountId: a!.accountId }, { idempotencyKey }));
      assert.deepEqual([credit.status, credit.token, credit.accountId], ['settled', 'USDC', a.accountId]);
      assert.ok(credit.txHash, 'a settled faucet credit names its transfer');
      await assert.rejects(own.sandbox.deposit({ amount: '0.50', accountId: b.accountId }, { idempotencyKey }), refusal(409, 'idempotency_key_reused'));
    } catch (error) {
      if (!(error instanceof HevnApiError) || error.code !== 'sandbox_faucet_balance_too_high') throw error;
      assert.equal(error.status, 409);
      t.diagnostic('the faucet refused with 409 sandbox_faucet_balance_too_high: funding the sub account by a move from the main wallet');
      const funded = await move('USDC', a.accountId, '0.50', 'fund');
      assert.deepEqual([funded.prepared.authorization, funded.receipt.status], ['debit', 'settled']);
    }
    assert.ok((await heldAtLeast(a.accountId, before + 500_000)) >= before + 500_000);
  });

  // An integrator that filed no KYB application of its own reads `kyb.status: notStarted` even when verified, so the
  // step goes by `verifiedAt`. The sandbox reviewer's approval sets it and opens the virtual accounts already requested.
  it('has the integrator account itself verified, as the sandbox reviewer', async (t) => {
    if ((await own.profile()).verifiedAt) return;
    try {
      await own.sandbox.kybStatus({ status: 'approved' });
    } catch (error) {
      if (!(error instanceof HevnApiError)) throw error;
      return t.skip(`the integrator account is not verified and the sandbox reviewer answered ${error.status} ${error.code}`);
    }
    assert.ok((await own.profile()).verifiedAt, 'the approval verifies the account');
  });

  it('opens a virtual account on the sub account and takes an emulated bank deposit', async (t) => {
    if (!need(t, a, 'no sub account was opened')) return;
    const accountId = a.accountId;
    await assert.rejects(own.banks.open({ product: 'eu', accountId }), refusal(409, 'account_destination_unsupported'));

    const requested = await own.banks.open({ product: 'us', accountId });
    assert.equal(requested.accountId, accountId);
    const opened = await pollUntil<Rail>(
      () => own.banks.get('us', { accountId }),
      (rail) => rail.status !== 'preparing' || rail.blockers.length > 0,
      { deadlineMs: 120_000, firstMs: 2_000 },
    );
    if (opened.status !== 'active' || !opened.id) {
      return t.skip(
        `the us virtual account of the sub account is ${opened.status}: ${opened.blockers.map((blocker) => blocker.code).join(', ') || 'no blockers'}`,
      );
    }
    assert.equal(opened.accountId, accountId);
    assert.ok(opened.requisites, 'an active virtual account carries its account details');

    const before = await held(accountId);
    const credit = await settled(() =>
      own.sandbox.deposit(
        { amount: '0.50', bankId: opened.id!, remitter: 'E2E Payer Inc', paymentReference: `e2e-${run}` },
        { idempotencyKey: `e2e-sub-wire-${run}` },
      ),
    );
    assert.deepEqual([credit.status, credit.accountId], ['settled', accountId]);
    assert.ok(micro(credit.credited) > 0, 'the deposit delivers USDC');
    assert.ok(credit.txHash, 'the credit names the transfer that delivered it to the address of the sub account');
    assert.ok((await heldAtLeast(accountId, before + micro(credit.credited))) >= before + micro(credit.credited));
    const { items } = await own.transactions.list({ accountId, limit: 20 });
    const row = items.find((seen) => seen.id === credit.transactionId);
    assert.ok(row, `the deposit ${credit.transactionId} is a row of the sub account's ledger`);
    assert.deepEqual([row.isIncome, row.accountId, row.remitter], [true, accountId, 'E2E Payer Inc']);
    bank = opened;

    // The list of one account: its own virtual accounts and nobody else's; none for a sub account that has none.
    const ofAccount = (await own.banks.list({ accountId })).rails.filter((rail) => rail.id);
    assert.ok(ofAccount.some((rail) => rail.id === opened.id));
    assert.ok(ofAccount.every((rail) => rail.accountId === accountId));
    const bare = await own.accounts.open({ label: `${LABEL}-c` });
    assert.deepEqual(
      (await own.banks.list({ accountId: bare.accountId })).rails.filter((rail) => rail.id),
      [],
    );
  });

  it('pays a bank contact from the sub account through its own virtual account, and has the bank side settled', async (t) => {
    if (!need(t, a, 'no sub account was opened') || !need(t, bank?.id, 'the sub account has no active virtual account to pay through')) return;
    const source = a;
    const before = await held(source.accountId);
    if (before < micro(BANK_PAYOUT)) return t.skip(`the sub account holds ${before / 1e6} USDC, less than the ${BANK_PAYOUT} to pay`);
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
    bankContactId = contact.id;
    const input = { contactId: contact.id, amount: BANK_PAYOUT, sourceAccount: source.accountId, paymentReference: `E2E ${run}` };
    const expected = { debit: { token: 'USDC', amount: BANK_PAYOUT }, quote: { fromAmount: BANK_PAYOUT } };

    await assert.rejects(own.payouts.send(input, expected), refusal(422, 'payout_bank_required'));
    // A virtual account opened on the other sub account is not this account's: the sandbox activates it at once.
    const elsewhere = b && (await own.banks.open({ product: 'us', accountId: b.accountId }));
    const other =
      elsewhere &&
      (await pollUntil<Rail>(
        () => own.banks.get('us', { accountId: b!.accountId }),
        (rail) => rail.status !== 'preparing' || rail.blockers.length > 0,
        { deadlineMs: 120_000, firstMs: 2_000 },
      ));
    if (other?.id && other.status === 'active') {
      await assert.rejects(own.payouts.send({ ...input, bankId: other.id }, expected), refusal(409, 'payout_bank_mismatch'));
    } else {
      t.diagnostic(`no active virtual account on the other sub account (${other?.status ?? 'none'}): the 409 payout_bank_mismatch check did not run`);
    }

    const { prepared, receipt } = await own.payouts.send({ ...input, bankId: bank.id }, expected, { idempotencyKey: `e2e-sub-bank-payout-${run}` });
    assert.deepEqual([prepared.authorization, prepared.kind], ['debit', 'fiat']);
    assert.ok(HexCheck.same(prepared.debit?.sourceAddress, source.address), 'the operation is sent by the sub account');
    assert.equal(prepared.debit?.amountAtomic, String(micro(BANK_PAYOUT)));
    assert.notEqual(receipt.status, 'failed');

    // The sandbox partner settles nothing on its own: until the signed debit is seen on chain the move answers payout_not_fundable.
    const moved = await pollUntil(
      async () => {
        try {
          return await own.sandbox.payoutStatus(prepared.id, { status: 'settled' });
        } catch (error) {
          if (error instanceof HevnApiError && error.code === 'payout_not_fundable') return null;
          throw error;
        }
      },
      (seen) => seen !== null,
      { deadlineMs: 180_000, firstMs: 10_000, capMs: 20_000 },
    );
    assert.deepEqual([moved?.status, moved?.accountId], ['settled', source.accountId]);
    const final = await own.payouts.get(prepared.id);
    assert.deepEqual([final.status, final.failure ?? null], ['settled', null]);
    const left = await pollUntil(
      () => held(source.accountId),
      (seen) => seen <= before - micro(BANK_PAYOUT),
      { deadlineMs: 180_000, firstMs: 5_000, capMs: 15_000 },
    );
    assert.ok(left <= before - micro(BANK_PAYOUT), `the sub account still holds ${left / 1e6} USDC`);
    const { items } = await own.transactions.list({ accountId: source.accountId, limit: 20 });
    assert.ok(
      items.some((seen) => !seen.isIncome && seen.id === (moved?.transactionId ?? final.transactionId)),
      'the payout is an outgoing row of the sub account',
    );
  });

  it('moves USDC from the sub account to the main wallet, back, and to the other sub account', async (t) => {
    if (!need(t, a, 'no sub account was opened') || !need(t, b, 'no sub account was opened')) return;
    const [aBefore, bBefore, walletBefore] = [await held(a.accountId), await held(b.accountId), await usdc(own)];
    if (aBefore < micro(MOVE)) return t.skip(`the sub account holds ${aBefore / 1e6} USDC; the faucet and the bank deposit both skipped`);
    const wallet = await own.smartWallet();

    const priced = await own.swaps.preview({ sourceAccount: a.accountId, destinationAccount: 'USDC', amount: MOVE });
    assert.deepEqual([micro(priced.quote.toAmount), micro(priced.quote.feeAmount)], [micro(MOVE), 0]);

    const out = await move(a.accountId, 'USDC', MOVE, 'out');
    assert.deepEqual([out.prepared.authorization, out.receipt.status], ['debit', 'settled']);
    assert.ok(HexCheck.same(out.prepared.debit?.sourceAddress, a.address) && HexCheck.same(out.prepared.debit?.address, wallet));
    assert.equal(await usdcChange(own, walletBefore, Number(MOVE)), Number(MOVE));

    // The same key again, once the move has left: the swap as it stands, with nothing to sign.
    const replayed = await own.swaps.create({ sourceAccount: a.accountId, destinationAccount: 'USDC', amount: MOVE }, { idempotencyKey: `e2e-sub-out-${run}` });
    assert.equal(replayed.id, out.prepared.id);
    assert.ok(['submitted', 'settled'].includes(replayed.status), replayed.status);
    assert.deepEqual([replayed.authorization ?? null, replayed.approval ?? null, replayed.debit ?? null], [null, null, null]);

    const back = await move('USDC', a.accountId, MOVE, 'in');
    assert.deepEqual([back.prepared.authorization, back.receipt.status], ['debit', 'settled']);
    assert.ok(HexCheck.same(back.prepared.debit?.sourceAddress, wallet) && HexCheck.same(back.prepared.debit?.address, a.address));

    const across = await move(a.accountId, b.accountId, MOVE, 'across');
    assert.equal(across.receipt.status, 'settled');
    assert.ok(HexCheck.same(across.prepared.debit?.sourceAddress, a.address) && HexCheck.same(across.prepared.debit?.address, b.address));
    assert.deepEqual([across.prepared.sourceAccount, across.prepared.destinationAccount], [a.accountId, b.accountId]);

    assert.ok((await heldAtLeast(b.accountId, bBefore + micro(MOVE))) >= bBefore + micro(MOVE));
    assert.equal(await usdcChange(own, walletBefore, 0), 0);
    const read = await own.swaps.get(across.prepared.id);
    assert.deepEqual([read.status, read.sourceAccount, read.destinationAccount], ['settled', a.accountId, b.accountId]);
  });

  it('pays a contact from a sub account with a debit the developer key co-signs', async (t) => {
    if (!need(t, b, 'no sub account was opened')) return;
    const source = b;
    const before = await held(source.accountId);
    if (before < micro(MOVE)) return t.skip(`the paying sub account holds ${before / 1e6} USDC; the move into it skipped`);
    const recipient: Hex = `0x${randomBytes(20).toString('hex')}`;
    const contact = await own.contacts.create({ name: `E2E sub payout ${run}`, crypto: { chain: 'base', token: 'USDC', address: recipient } });
    contactId = contact.id;
    const input = { contactId: contact.id, sourceAccount: source.accountId };

    await assert.rejects(
      own.payouts.send({ ...input, amount: '1.01' }, { debit: { token: 'USDC', amount: '1.01', address: recipient } }),
      refusal(422, 'sandbox_amount_limit_exceeded'),
    );
    const { prepared, receipt } = await own.payouts.send(
      { ...input, amount: MOVE },
      { debit: { token: 'USDC', amount: MOVE, address: recipient }, quote: { fromAmount: MOVE } },
      { idempotencyKey: `e2e-sub-payout-${run}` },
    );

    assert.deepEqual([prepared.authorization, receipt.status], ['debit', 'settled']);
    assert.ok(HexCheck.same(prepared.debit?.sourceAddress, source.address), 'the operation is sent by the sub account');
    assert.ok(receipt.transactionHash, 'a settled payout names its transaction');
    const left = await pollUntil(
      () => held(source.accountId),
      (seen) => seen <= before - micro(MOVE),
      { deadlineMs: 180_000, firstMs: 5_000, capMs: 15_000 },
    );
    assert.ok(left <= before - micro(MOVE), `the sub account still holds ${left / 1e6} USDC`);
    assert.equal((await own.payouts.get(prepared.id)).status, 'settled');
  });

  it('keeps a ledger per sub account', async (t) => {
    if (!need(t, a, 'no sub account was opened') || !need(t, b, 'no sub account was opened')) return;
    await own.transactions.sync();
    const [ofA, ofB] = [await own.transactions.list({ accountId: a.accountId, limit: 50 }), await own.transactions.list({ accountId: b.accountId, limit: 50 })];

    assert.ok(
      ofA.items.every((row) => row.accountId === a!.accountId),
      'the filter keeps the rows of one sub account',
    );
    assert.ok(
      ofB.items.every((row) => row.accountId === b!.accountId),
      'the filter keeps the rows of one sub account',
    );
    if (!ofA.items.length) return t.skip('nothing was credited to the sub account in this or an earlier run');
    assert.ok(
      ofA.items.some((row) => row.isIncome),
      'a credit is an income row of the sub account',
    );
    const summary = await own.transactions.summary({ accountId: a.accountId });
    assert.ok(summary.inflowCount >= 1);
  });

  it('refuses RD in the sandbox, an archive, an unknown id, and a sub account for a client', async (t) => {
    if (!need(t, a, 'no sub account was opened')) return;
    await assert.rejects(own.accounts.open({ label: `${LABEL}-rd`, asset: 'RD' }), refusal(409, 'account_destination_unsupported'));
    await assert.rejects(own.accounts.archive(a.accountId), refusal(409, 'account_archive_unsupported'));
    await assert.rejects(own.accounts.get(`acc_${randomUUID().replaceAll('-', '')}`), refusal(404, 'account_not_found'));

    const [client] = (await hevn.clients.list({ status: 'ready', limit: 1 })).items;
    if (!client) return t.diagnostic('no ready client to try a sub account on: the 403 account_not_controlled check did not run');
    // The typed handles offer no sub account on a client; the raw request shows the API's own refusal.
    const refused = hevn.clients.client(client.id).post('/client/accounts', { kind: 'sub', label: `${LABEL}-client` });
    await assert.rejects(refused, refusal(403, 'account_not_controlled'));
  });
});
