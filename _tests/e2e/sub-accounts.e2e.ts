import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import { HevnApiError, IntentRefused, pollUntil, type Hevn, type SubAccount } from '../../src/index.ts';

import { fundOwnWallet, micro, need, refusal, session, Settings, type Sandbox } from './harness.ts';
import { CustomerWallet } from './wallet.ts';

const env = Settings.sandbox();
const AMOUNT = 0.1;

describe('sub accounts of the integrator account against the sandbox', { skip: typeof env === 'string' ? env : false, timeout: 1_800_000 }, () => {
  const sbx = env as Sandbox;
  const label = Settings.get('E2E_SUB_LABEL') ?? 'e2e-sub';
  let hevn: Hevn;
  let first: SubAccount | undefined;
  let second: SubAccount | undefined;

  const balance = async (accountId: string) => micro((await hevn.own.accounts.get(accountId)).balance);

  before(async () => {
    hevn = session(sbx);
    await fundOwnWallet(hevn, 0.5);
  });

  after(async () => {
    for (const sub of [first, second]) {
      if (!sub) continue;
      const left = (await hevn.own.accounts.get(sub.id).catch(() => null))?.balance ?? 0;
      if (left > 0) await hevn.own.swaps.send({ from: sub.id, to: 'hevn', amount: left }).catch(() => undefined);
    }
  });

  it('opens a USDC sub account once per label', async (t) => {
    try {
      first = await hevn.own.accounts.open({ label });
      second = await hevn.own.accounts.open({ label: `${label}-2` });
    } catch (error) {
      if (error instanceof HevnApiError && error.code === 'safe_mode_required') return t.skip('the main wallet is not protected by co-signing');
      throw error;
    }
    assert.equal((await hevn.own.accounts.open({ label })).id, first.id);
    assert.equal((await hevn.own.accounts.sub(first.id)).address.toLowerCase(), first.address.toLowerCase());
    const ids = (await hevn.own.accounts.list()).map((row) => row.id);
    assert.ok(ids.includes(first.id) && ids.includes(second.id));
  });

  it('funds the sub account from the faucet by accountId', async (t) => {
    if (!need(t, first, 'no sub account')) return;
    if ((await balance(first.id)) >= micro(AMOUNT * 2)) return;
    await hevn.own.sandbox.faucet({ amount: '1.00', token: 'USDC', accountId: first.id }).catch((error: unknown) => {
      if (!(error instanceof HevnApiError)) throw error;
      t.diagnostic(`faucet refused: ${error.code}`);
    });
    await pollUntil(
      () => balance(first!.id),
      (seen) => seen > 0,
      { firstMs: 3_000, deadlineMs: 120_000 },
    ).catch(() => undefined);
  });

  it('moves USDC from the sub account to the main wallet, back, and to the other sub account', async (t) => {
    if (!need(t, first, 'no sub account') || !need(t, second, 'no second sub account')) return;
    if ((await balance(first.id)) < micro(AMOUNT)) return t.skip('the sub account holds too little');
    const out = await hevn.own.swaps.send({ from: first.id, to: 'hevn', amount: AMOUNT });
    const back = await hevn.own.swaps.send({ from: 'hevn', to: first.id, amount: AMOUNT });
    const between = await hevn.own.swaps.send({ from: first.id, to: second.id, amount: AMOUNT });
    for (const moved of [out, back, between]) assert.notEqual(moved.receipt.status, 'failed');
  });

  it('pays a fresh address from the sub account with an operation the sub account sends', async (t) => {
    if (!need(t, first, 'no sub account')) return;
    if ((await balance(first.id)) < micro(AMOUNT)) return t.skip('the sub account holds too little');
    const wallet = CustomerWallet.generate(Settings.get('E2E_BASE_RPC_URL') ?? 'https://sepolia.base.org', hevn.environment.chainId);
    const contact = await hevn.own.contacts.create({ name: 'e2e sub payout', crypto: { chain: 'base', token: 'USDC', address: wallet.address } });
    const { receipt } = await hevn.own.payouts.send({ contactId: contact.id, amount: AMOUNT, sourceAccount: first.id }, { debit: { from: first.address } });
    assert.notEqual(receipt.status, 'failed');
    await hevn.own.contacts.remove(contact.id).catch(() => undefined);
  });

  it('keeps a ledger per sub account', async (t) => {
    if (!need(t, first, 'no sub account')) return;
    const { transactions } = await hevn.own.transactions.list({ accountId: first.id, limit: 20 });
    for (const row of transactions) if (row.accountId != null) assert.equal(row.accountId, first.id);
  });

  it('refuses an archive, an unknown id, and a move the SDK cannot attribute', async (t) => {
    if (!need(t, first, 'no sub account')) return;
    await assert.rejects(hevn.own.accounts.archive(first.id), refusal(409));
    await assert.rejects(hevn.own.accounts.get('00000000-0000-0000-0000-000000000000'), refusal(404));
    await assert.rejects(
      hevn.own.swaps.send({ from: first.id, to: first.id, amount: AMOUNT }),
      (error: unknown) => error instanceof IntentRefused || error instanceof HevnApiError,
    );
  });
});
