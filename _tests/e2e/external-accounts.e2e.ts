import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';

import { TOKENS, pollUntil, type Hevn, type Hex, type UserAccount, type WalletFunding } from '../../src/index.ts';

import { need, session, Settings, type Sandbox } from './harness.ts';
import { CustomerWallet } from './wallet.ts';

const env = Settings.sandbox();
const AMOUNT = 0.2;
const GAS_WEI = 200_000_000_000_000n;

describe('an external account of the integrator account against the sandbox', { skip: typeof env === 'string' ? env : false, timeout: 1_800_000 }, () => {
  const sbx = env as Sandbox;
  let hevn: Hevn;
  let wallet: CustomerWallet;
  let account: UserAccount | undefined;
  let contactId: string | undefined;
  let quoteId: string | undefined;
  let funding: WalletFunding | undefined;

  before(() => {
    hevn = session(sbx);
    wallet = CustomerWallet.generate(Settings.get('E2E_BASE_RPC_URL') ?? 'https://sepolia.base.org', hevn.environment.chainId);
  });

  after(async () => {
    if (contactId) await hevn.own.contacts.remove(contactId).catch(() => undefined);
    if (account) await hevn.own.accounts.archive(account.id).catch(() => undefined);
  });

  it('registers a throwaway wallet as an external account and reads it back', async () => {
    const registered = await hevn.own.accounts.register({ chain: 'base', address: wallet.address, label: `e2e-${randomUUID().slice(0, 8)}` });
    account = registered;
    assert.equal(registered.account, 'external/USDC');
    assert.equal((await hevn.own.accounts.get(registered.id)).address?.toLowerCase(), wallet.address.toLowerCase());
  });

  it('books a payout the external account funds and checks the transfer it must send', async (t) => {
    if (!need(t, account, 'no external account')) return;
    const recipient = CustomerWallet.generate(wallet.rpcUrl, wallet.chainId);
    contactId = (await hevn.own.contacts.create({ name: 'e2e external payout', crypto: { chain: 'base', token: 'USDC', address: recipient.address } })).id;
    const booked = await hevn.own.payouts.fromWallet({ contactId, amount: AMOUNT, sourceAccount: account.id }, { transfer: { from: wallet.address } });
    quoteId = booked.quote.quoteId;
    funding = booked.funding;
    assert.equal(funding.fromAddress.toLowerCase(), wallet.address.toLowerCase());
    assert.equal(funding.tokenAddress.toLowerCase(), TOKENS.USDC!.addresses[hevn.environment.chainId]!.toLowerCase());
  });

  it('sends the transfer from the wallet and sees the payout funded', async (t) => {
    if (!need(t, funding, 'no wallet funding') || !need(t, quoteId, 'no payout')) return;
    const key = Settings.get('E2E_FUNDER_KEY');
    if (!key) return t.skip('E2E_FUNDER_KEY is not set: nothing pays the gas and USDC of the throwaway wallet');
    const funder = CustomerWallet.fromKey(key, wallet.rpcUrl, wallet.chainId);
    await funder.sendEth(wallet.address, GAS_WEI);
    await funder.sendTokens(funding.tokenAddress as Hex, wallet.address, BigInt(funding.amountAtomic));
    await wallet.send(funding);
    const funded = await pollUntil(
      () => hevn.own.payouts.funding(quoteId!),
      (state) => state.status !== 'awaiting',
      { deadlineMs: 300_000, firstMs: 10_000, capMs: 20_000 },
    );
    assert.equal(funded.status, 'funded');
  });
});
