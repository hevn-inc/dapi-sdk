// Live sandbox: what the developer key signs from the integrator's own main wallet, by running examples/own-account/*.ts
// as child processes and checking the money through the SDK and on chain.
//
// Prerequisites:
//   - HEVN_KEY_PEM and HEVN_EMAIL of an activated sandbox integrator (environment or ./.env);
//   - for the bank payout and payroll steps, an integrator account that may pay a bank contact (verified); a refusal
//     there fails the step with the example's own output.
// Optional: E2E_BASE_RPC_URL (default https://sepolia.base.org) for the on-chain read of the recipient.
// The main wallet is topped up from the sandbox faucet when it runs low. Amounts stay inside the sandbox limits:
// at most 1 per payout, a faucet that only tops up a wallet holding less than 1.
//
// Run: npm run test:e2e:own-account
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { before, describe, it } from 'node:test';

import { TOKENS, pollUntil, type Hevn, type Hex } from '../../src/index.ts';

import { example, exampleRefusal, field, fundOwnWallet, micro, sandbox, session, setting, usdc, usdcChange, type Sandbox } from './harness.ts';
import { CustomerWallet } from './wallet.ts';

const AMOUNT = '0.10';
const env = sandbox();

describe('the integrator account against the sandbox', { skip: typeof env === 'string' ? env : false, timeout: 1_800_000 }, () => {
  const sbx = env as Sandbox;
  let hevn: Hevn;
  let usdcContract: Hex;
  let recipient: CustomerWallet;

  before(async () => {
    hevn = session(sbx);
    await hevn.login();
    const { chainId } = hevn.environment;
    usdcContract = TOKENS.USDC!.addresses[chainId]!;
    recipient = CustomerWallet.generate(setting('E2E_BASE_RPC_URL') ?? 'https://sepolia.base.org', chainId);
  });

  it(`payout.ts sends ${AMOUNT} USDC from the main wallet to a fresh address on Base`, async () => {
    await fundOwnWallet(hevn, 0.5);
    const before = await usdc(hevn.own);
    const contact = await hevn.own.contacts.create({ name: `e2e ${recipient.address}`, crypto: { chain: 'base', token: 'USDC', address: recipient.address } });
    const out = await example(sbx, 'own-account/payout', [contact.id, AMOUNT, recipient.address]);
    assert.equal(field(out, /^payout \S+ (\S+)/m), 'settled');
    const received = await pollUntil(
      () => recipient.tokens(usdcContract),
      (seen) => seen > 0n,
      { deadlineMs: 120_000, firstMs: 2_000 },
    );
    assert.equal(received, BigInt(micro(AMOUNT)));
    assert.equal(await usdcChange(hevn.own, before, -Number(AMOUNT)), -Number(AMOUNT));
    await hevn.own.contacts.remove(contact.id).catch(() => undefined);
  });

  it(`sandbox-transfer.ts pays ${AMOUNT} USDC from the main wallet to a client`, async (t) => {
    const { items } = await hevn.clients.list({ status: 'ready', limit: 50 });
    const to = items.find((client) => client.baseSmartWallet && client.email);
    if (!to) return t.skip('no ready client that holds a HEVN wallet to receive the transfer');
    const receiver = hevn.clients.client(to.id);
    const [ownBefore, toBefore] = [await usdc(hevn.own), await usdc(receiver)];
    const out = await example(sbx, 'own-account/sandbox-transfer', [to.id, AMOUNT]);
    const credited = field(out, /^sandbox credit (\S+)/m) === 'settled' ? Number(AMOUNT) : 0;
    assert.equal(field(out, /^payout \S+ (\S+)/m), 'settled');
    assert.equal(await usdcChange(receiver, toBefore, Number(AMOUNT)), Number(AMOUNT));
    assert.equal(await usdcChange(hevn.own, ownBefore, credited - Number(AMOUNT)), credited - Number(AMOUNT));
  });

  // A bank payout names a virtual account of its source, so the main wallet needs one before it can pay a bank contact.
  it('virtual-account.ts opens the eu virtual account of the main wallet', async () => {
    const out = await example(sbx, 'common/virtual-account', ['own', 'eu']);
    assert.equal(field(out, /^rail \S+ (\S+) bnk_/m), 'active');
  });

  it('bank-payout.ts pays 0.20 USDC to a SEPA beneficiary and settles it', async () => {
    await fundOwnWallet(hevn, 0.9);
    const before = await usdc(hevn.own);
    const out = await example(sbx, 'own-account/bank-payout', ['0.20', 'settled']);
    assert.match(out, /^option sepa EUR .* ok$/m);
    assert.equal(field(out, /^payout status (\S+)/m), 'settled');
    assert.equal(await usdcChange(hevn.own, before, -0.2), -0.2);
  });

  // Kept more than 0.20 away from every other payout: the sandbox attributes returned money by amount.
  it('bank-payout.ts gets a 0.50 payout refunded back to the main wallet', async () => {
    await fundOwnWallet(hevn, 0.6);
    const before = await usdc(hevn.own);
    const out = await example(sbx, 'own-account/bank-payout', ['0.50', 'refunded']);
    assert.equal(field(out, /^payout status (\S+)/m), 'refunded');
    assert.equal(await usdcChange(hevn.own, before, 0), 0);
  });

  it('payroll.ts pays two contractors once, however many times the run is driven', async () => {
    await fundOwnWallet(hevn, 0.3);
    const run = `run-${randomUUID().slice(0, 8)}`;
    const before = await usdc(hevn.own);
    const first = await example(sbx, 'own-account/payroll', [run, '0.10']);
    const again = await example(sbx, 'own-account/payroll', [run, '0.10']);
    const paid = (out: string) => [...out.matchAll(/^paid (\S+) (po_\S+)/gm)].map((m) => `${m[1]} ${m[2]}`);
    assert.equal(paid(first).length, 2);
    assert.deepEqual(paid(again), paid(first));
    assert.equal(await usdcChange(hevn.own, before, -0.2), -0.2);
  });

  it('arb-account.ts finds USDC_ARB at the main wallet address, and refuses to spend from it', async (t) => {
    const balance = await hevn.own.balance();
    if (!balance.accounts.some((row) => row.account === 'USDC_ARB')) return t.skip('the integrator account holds no USDC_ARB account in this environment');
    const own = await hevn.own.profile();
    const out = await example(sbx, 'own-account/arb-account', [AMOUNT]);
    assert.match(out, /^account USDC_ARB \S+ \S+$/m);
    const [, chain, address, wallet, settlement] = out.match(/^deposit USDC on (\S+) \d+ token (0x[0-9a-fA-F]{40}) to (\S+) settlement (\S+)$/m) ?? [];
    assert.equal(chain, 'arb', out);
    assert.ok(address, out);
    assert.equal(wallet, own.baseSmartWallet);
    assert.equal(settlement, 'false');
    assert.match(out, /^ledger USDC_ARB rows \d+$/m);
    assert.match(out, /^swap from USDC_ARB refused 422 account_not_supported$/m);
  });

  it('swap.ts is refused in the sandbox, which has no exchange venue', async () => {
    const out = await exampleRefusal(sbx, 'own-account/swap', ['USDC', 'EURC', '0.20'], 2);
    assert.match(out, /^swap refused: 422 swap_route_unavailable /m);
  });
});
