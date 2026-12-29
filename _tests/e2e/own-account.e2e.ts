import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { before, describe, it } from 'node:test';

import type { Hevn } from '../../src/index.ts';

import { example, exampleRefusal, field, fundOwnWallet, session, Settings, usdc, type Sandbox } from './harness.ts';
import { CustomerWallet } from './wallet.ts';

const env = Settings.sandbox();
const AMOUNT = '0.10';

describe('the integrator account against the sandbox', { skip: typeof env === 'string' ? env : false, timeout: 1_800_000 }, () => {
  const sbx = env as Sandbox;
  let hevn: Hevn;

  before(async () => {
    hevn = session(sbx);
    await fundOwnWallet(hevn, 0.5);
  });

  it('me.ts reads the account, its balances and its signing key', async () => {
    const output = await example(sbx, 'common/me', []);
    assert.match(output, /^account /m);
    assert.match(output, new RegExp(`signing key ${hevn.signingKey!.fingerprint}`));
  });

  it(`sandbox-transfer.ts pays ${AMOUNT} USDC from the main wallet to a fresh address on Base`, async () => {
    const wallet = CustomerWallet.generate(Settings.get('E2E_BASE_RPC_URL') ?? 'https://sepolia.base.org', hevn.environment.chainId);
    const before = await usdc(hevn.own);
    const output = await example(sbx, 'own-account/sandbox-transfer', [wallet.address, AMOUNT]);
    assert.match(field(output, /^payout \S+ (\S+)/m), /^(confirmed|confirming|pending|completed)$/);
    assert.ok((await usdc(hevn.own)) <= before + 1_000_000);
  });

  it('payout.ts pays a saved wallet contact and checks the debit before signing', async () => {
    const wallet = CustomerWallet.generate(Settings.get('E2E_BASE_RPC_URL') ?? 'https://sepolia.base.org', hevn.environment.chainId);
    const contact = await hevn.own.contacts.create({
      name: `e2e ${randomUUID().slice(0, 8)}`,
      crypto: { chain: 'base', token: 'USDC', address: wallet.address },
    });
    const output = await example(sbx, 'own-account/payout', [contact.id, AMOUNT]);
    assert.match(output, /^payout \S+ \S+/m);
  });

  it('virtual-account.ts requests the eu virtual account of the main wallet', async () => {
    assert.match(await example(sbx, 'common/virtual-account', ['own', 'eu']), /^virtual account eu /m);
  });

  it('bank-payout.ts pays a SEPA beneficiary from the account its bank belongs to and has the bank side settle it', async (t) => {
    await fundOwnWallet(hevn, 1);
    await fundOwnWallet(hevn, 1, 'EURC');
    const output = await example(sbx, 'own-account/bank-payout', ['1.00', 'settled']);
    if (/^no route yet/m.test(output)) return t.skip('no route yet');
    assert.match(field(output, /^payout .* from (\S+)$/m), /^(USDC|EURC|RD)$/);
    assert.equal(field(output, /^bank payout (\S+)/m), 'completed');
  });

  it('payroll.ts pays two contractors once, however many times the run is driven', async () => {
    const run = `e2e-${randomUUID().slice(0, 8)}`;
    const first = await example(sbx, 'own-account/payroll', [run, AMOUNT]);
    assert.equal(first.match(/^paid /gm)?.length, 2);
    const second = await example(sbx, 'own-account/payroll', [run, AMOUNT]);
    assert.equal(second.match(/^already paid /gm)?.length, 2);
  });

  it('swap.ts is refused in the sandbox, or by the SDK when the route cannot be checked', async () => {
    await exampleRefusal(sbx, 'own-account/swap', ['USDC', 'EURC', '1'], [0, 2, 3]);
  });
});
