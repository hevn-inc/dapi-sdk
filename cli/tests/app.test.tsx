import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ENVIRONMENTS, HevnApiError, IntentRefused, SigningKey, type Contact, type PayoutQuote, type SwapQuote } from '@hevn/dapi-sdk';

import { DemoBackend } from '../fixtures/demo.ts';
import { Commands } from '../src/commands.ts';
import { Amount, Desk, Failure, type AccountRow, type RouteOption } from '../src/desk.ts';
import { Launch } from '../src/launch.tsx';
import { Orders } from '../src/screens/send.tsx';
import { Flow, Money } from '../src/money.ts';
import { Terminal } from '../src/terminal.ts';
import { Stage } from './stage.tsx';

const { enter, escape, down, tab, ctrlK } = Stage.KEYS;
const TO_SUB = [enter, down, down];
const TO_VAULT = [enter, down, down, down, down, down, down];
const TO_BANK = [enter, down, down, down, down];
const SUB_ADDRESS = '0x3f9A62c1D7b04E85a6C2f1B09d47E3a85C6b10F2';

describe('shell', () => {
  it('renders the dashboard from the account, its balances and its transactions', async () => {
    const stage = await Stage.open();
    const frame = stage.frame();
    assert.match(frame, /HEVN\s+treasury@acme\.example\s+sandbox-api\.hevn\.finance\s+● sandbox/);
    assert.match(frame, /TOTAL BALANCE/);
    assert.match(frame, /investor-1042/);
    assert.match(frame, /\+18,000\.00 USDC\s+3h ago/);
    assert.match(frame, /USDC FLOW · 14D/);
    assert.match(frame, /1-7 sections/);
    assert.doesNotMatch(frame, /PRODUCTION/);
    stage.close();
  });

  it('shows a loud production banner, six sections and no sandbox commands', async () => {
    const stage = await Stage.open({ demo: { production: true } });
    assert.match(stage.frame(), /api\.hevn\.finance\s+▲ PRODUCTION · REAL MONEY/);
    assert.match(stage.frame(), /1-6 sections/);
    assert.doesNotMatch(stage.frame(), /Sandbox/);
    await stage.press('/');
    assert.match(stage.frame(), /11 of 11 commands/);
    await stage.type('faucet');
    assert.match(stage.frame(), /No command matches/);
    stage.close();
  });

  it('keeps the host visible in the compact layout and flags overridden endpoints', async () => {
    const stage = await Stage.open({ columns: 88, rows: 30, demo: { overrides: ['API'] } });
    assert.match(stage.frame(), /sandbox-api\.hevn\.finance\s+● custom API\s+● sandbox/);
    stage.close();
  });

  it('treats the production host as production whatever the environment is called', () => {
    const desk = new Desk({ apiKey: 'k', signingKey: SigningKey.generate(), environment: { ...ENVIRONMENTS.sandbox, apiUrl: ENVIRONMENTS.production.apiUrl } });
    assert.equal(desk.production, true);
  });

  it('filters the command palette as the query is typed and runs the chosen command', async () => {
    const stage = await Stage.open();
    await stage.press('/');
    assert.match(stage.frame(), /15 of 15 commands/);
    await stage.type('rec');
    assert.match(stage.frame(), /❯ \/recipients/);
    assert.doesNotMatch(stage.frame(), /\/faucet|15 of 15/);
    await stage.press(enter);
    await stage.wait(120);
    assert.match(stage.frame(), /Ardenne Fabrication SARL\s+Bank account/);
    stage.close();
  });

  it('opens the palette with Ctrl+K and closes it with Esc without leaving the screen', async () => {
    const stage = await Stage.open({ start: { section: 'accounts' } });
    await stage.press(ctrlK);
    assert.match(stage.frame(), /Command palette/);
    await stage.press(escape);
    assert.doesNotMatch(stage.frame(), /Command palette/);
    assert.match(stage.frame(), /treasury-reserve\s+Sub account\s+RD/);
    stage.close();
  });

  it('moves between sections with digits and Tab, and shows the keymap on ?', async () => {
    const stage = await Stage.open();
    await stage.press('6');
    await stage.wait(120);
    assert.match(stage.frame(), /Showing\s+all transactions/);
    await stage.press(tab);
    assert.match(stage.frame(), /SANDBOX TOOLS/);
    await stage.press('?');
    assert.match(stage.frame(), /Keyboard shortcuts/);
    assert.match(stage.frame(), /1-7\s+jump to a section/);
    stage.close();
  });

  it('asks for a larger terminal instead of drawing a broken layout', async () => {
    const stage = await Stage.open({ columns: 60, rows: 18 });
    assert.match(stage.frame(), /needs a larger terminal/);
    assert.match(stage.frame(), /60×18/);
    stage.close();
  });

  it('plays a short splash and then shows the balance when motion is on', async () => {
    const stage = await Stage.open({ capabilities: { motion: true } });
    assert.match(stage.frame(), /█ █ █▀▀ █ █ █▄ █/);
    await stage.wait(2300);
    assert.match(stage.frame(), /TOTAL BALANCE/);
    assert.match(stage.frame(), /▀█  █▀█ █▀█/);
    stage.close();
  });

  it('falls back to ASCII glyphs and borders', async () => {
    const stage = await Stage.open({ capabilities: { unicode: false, color: false } });
    assert.match(stage.frame(), /\+-{20,}\+/);
    assert.match(stage.frame(), /100,660\.80\s+USD/);
    assert.doesNotMatch(stage.frame(), /[╭█●]/);
    stage.close();
  });
});

describe('signing through the real SDK', () => {
  it('shows what is signed and sends nothing when the prompt is cancelled', async () => {
    const stage = await Stage.open({ start: { section: 'send' } });
    await stage.toSigning(TO_SUB, '25');
    const prompt = stage.frame();
    assert.match(prompt, /Sign with your signing key\? · Move between your accounts/);
    assert.match(prompt, new RegExp(`From address\\s+${DemoBackend.WALLET}`));
    assert.match(prompt, new RegExp(`To address\\s+${SUB_ADDRESS}`));
    assert.match(prompt, /Amount\s+25\.00 USDC/);
    assert.match(prompt, /refused unless it debits exactly 25\.00 USDC/);
    await stage.press(escape);
    assert.match(stage.frame(), /Cancelled\. Nothing was signed\./);
    assert.match(stage.frame(), /REVIEW · MOVE BETWEEN YOUR ACCOUNTS/);
    assert.equal(stage.backend.sent('/moves/quote/submit').length, 0);
    stage.close();
  });

  it('co-signs a verified debit once and reports how it was signed', async () => {
    const stage = await Stage.open({ start: { section: 'send' } });
    await stage.toSigning(TO_SUB, '25');
    stage.view.stdin.write(enter);
    stage.view.stdin.write(enter);
    await stage.wait(300);
    const [open] = stage.backend.sent('/moves/quote');
    assert.deepEqual(
      { from: open.body?.from, to: open.body?.to, fromToken: open.body?.fromToken, amount: open.body?.amount },
      { from: 'hevn', to: 'acc_inv1042', fromToken: 'USDC', amount: 25 },
    );
    assert.match(String(stage.desk.signed.values().next().value), /^[0-9a-f-]{36}$/);
    assert.equal(stage.backend.sent('/moves/quote/submit').length, 1);
    const confirms = stage.backend.calls.filter((call) => call.path === '/signing/submit');
    assert.equal(confirms.length, 1);
    assert.equal(confirms[0].body?.signingPublicKey, stage.desk.hevn.signingKey?.publicKey);
    assert.match(stage.frame(), /Signed as\s+An exact debit, checked against what you approved/);
    assert.match(stage.frame(), /✓ Settle\s+done/);
    assert.equal(stage.backend.balanceOf('acc_inv1042'), '12505.00');
    stage.close();
  });

  it('refuses a debit for another amount, and a retry signs the same booked quote again', async () => {
    const stage = await Stage.open({ start: { section: 'send' }, prepare: (backend) => (backend.script.debitAmount = '26') });
    await stage.toSigning(TO_SUB, '25');
    await stage.press(enter);
    await stage.wait(300);
    assert.match(stage.frame(), /Refused to sign \(operation_mismatch\)/);
    assert.match(stage.frame(), /✗ Verify and sign\s+nothing was signed/);
    assert.equal(stage.confirms(), 0);
    stage.backend.script.debitAmount = undefined;
    await stage.press('r');
    await stage.wait(300);
    assert.deepEqual([stage.backend.sent('/moves/quote').length, stage.backend.sent('/signing/payload').length, stage.confirms()], [2, 2, 1]);
    assert.match(stage.frame(), /✓ Settle\s+done/);
    stage.close();
  });

  it('refuses an intent where only an exact debit is legitimate', async () => {
    const stage = await Stage.open({ start: { section: 'send' }, prepare: (backend) => (backend.script.mode = 'message_signature') });
    await stage.toSigning(TO_VAULT, '40', [enter, enter]);
    assert.match(stage.frame(), /Address\s+0x52e7B0a9C3d418F6a07E2b95D1c8A4f306B9e7D1/);
    await stage.press(enter);
    await stage.wait(300);
    assert.match(stage.frame(), /Refused to sign \(authorization_kind\)/);
    assert.equal(stage.confirms(), 0);
    stage.close();
  });

  it('signs an intent for a bank payout from the main account without claiming an exact debit', async () => {
    const stage = await Stage.open({ start: { section: 'send' }, prepare: (backend) => (backend.script.mode = 'message_signature') });
    await stage.toSigning(TO_BANK, '4200.5', [enter, enter]);
    const prompt = stage.frame();
    assert.match(prompt, /IBAN\s+FR7630006000011234567890189/);
    assert.match(prompt, /Recipient id\s+ct_ardenne/);
    assert.match(prompt, /Fee\s+1\.50 USDC, any conversion fee is inside the rate/);
    assert.match(prompt, /Recipient gets\s+at least 4,199\.00 EUR/);
    assert.match(prompt, /order bound to your main account/);
    assert.doesNotMatch(prompt, /debits exactly/);
    await stage.press(enter);
    await stage.wait(300);
    const quotes = stage.backend.sent('/payouts/quote');
    assert.deepEqual([quotes.length, quotes[0].body?.bankAccountId], [1, 'bnk_eu']);
    assert.deepEqual(
      stage.backend.sent('/payouts/quote/submit').map((call) => call.body?.quoteId),
      [...stage.backend.payments.keys()],
    );
    assert.match(stage.frame(), /Signed as\s+An order bound to your main account, amount as quoted/);
    stage.close();
  });

  it('labels a payment filed for approval as not signed, and refuses booked terms that differ from the order', async () => {
    const proposed = await Stage.open({
      start: { section: 'send' },
      prepare: (backend) => backend.script.prepares.push([200, { outcome: 'proposal', proposal: { id: 'prp_1', status: 'pending' } }]),
    });
    await proposed.toSigning(TO_VAULT, '40', [enter, enter]);
    await proposed.press(enter);
    await proposed.wait(300);
    assert.match(proposed.frame(), /Signed as\s+Not signed: filed as a transfer request/);
    assert.equal(proposed.confirms(), 0);
    proposed.close();

    const differs = await Stage.open({ start: { section: 'send' }, prepare: (backend) => (backend.script.quoteAmount = '41') });
    await differs.toSigning(TO_VAULT, '40', [enter, enter]);
    await differs.press(enter);
    await differs.wait(300);
    assert.match(differs.frame(), /Refused to sign \(quote_mismatch\)/);
    assert.equal(differs.backend.sent('/payouts/quote/submit').length + differs.backend.sent('/signing/payload').length, 0);
    differs.close();
  });

  it('keeps the booked payment when the outcome is unknown, across leaving the screen, and retries it', async () => {
    const stage = await Stage.open({ start: { section: 'send' }, prepare: (backend) => backend.script.submits.push('drop') });
    await stage.toSigning(TO_SUB, '25');
    await stage.press(enter);
    await stage.wait(300);
    assert.match(stage.frame(), /Outcome unknown/);
    assert.match(stage.frame(), /\? Submit\s+no answer, the outcome is unknown/);
    assert.match(stage.frame(), /r retry with the same key\s+a check Activity/);
    assert.doesNotMatch(stage.frame(), /not sent|Nothing was sent/);
    await stage.press(escape, enter);
    assert.match(stage.frame(), /Outcome unknown/);
    await stage.press('a');
    await stage.wait(150);
    assert.match(stage.frame(), /Showing\s+all transactions/);
    await stage.press('3');
    await stage.wait(200);
    assert.match(stage.frame(), /RECEIPT · MOVE BETWEEN YOUR ACCOUNTS/);
    assert.match(stage.frame(), /Outcome unknown/);
    await stage.press('r');
    await stage.wait(300);
    const key = [...stage.desk.signed][0];
    assert.deepEqual([stage.backend.sent('/moves/quote').length, stage.backend.sent('/moves/quote/submit').length], [2, 1]);
    assert.match(stage.frame(), new RegExp(`Request key\\s+${key}`));
    assert.match(stage.frame(), /✓ Settle\s+done/);
    assert.equal(stage.backend.balanceOf('acc_inv1042'), '12505.00');
    stage.close();
  });

  it('ignores Enter right after the prompt opens', async () => {
    const stage = await Stage.open({ start: { section: 'send' }, armMs: 500 });
    await stage.toSigning(TO_SUB, '25');
    await stage.press(enter);
    assert.equal(stage.backend.sent('/moves/quote/submit').length, 0);
    assert.match(stage.frame(), /Press Enter to sign and send/);
    await stage.wait(500);
    await stage.press(enter);
    await stage.wait(300);
    assert.equal(stage.backend.sent('/moves/quote/submit').length, 1);
    stage.close();
  });

  it('asks for y in production, and for the typed amount when an exact debit is not guaranteed', async () => {
    const exact = await Stage.open({ start: { section: 'send' }, demo: { production: true } });
    await exact.toSigning(TO_SUB, '25');
    assert.match(exact.frame(), /PRODUCTION, real money/);
    assert.match(exact.frame(), /Press y to sign and send/);
    await exact.press(enter);
    assert.equal(exact.backend.sent('/moves/quote/submit').length, 0);
    await exact.press('y');
    await exact.wait(300);
    assert.equal(exact.backend.sent('/moves/quote/submit').length, 1);
    exact.close();

    const quoted = await Stage.open({ start: { section: 'send' }, demo: { production: true } });
    await quoted.toSigning(TO_BANK, '4200.5', [enter, enter]);
    assert.match(quoted.frame(), /Type the amount 4200\.5 and press Enter to sign/);
    await quoted.press('y', enter);
    await quoted.type('4200');
    await quoted.press(enter);
    assert.equal(quoted.backend.sent('/payouts/quote/submit').length, 0);
    await quoted.type('4200.50');
    await quoted.press(enter);
    await quoted.wait(300);
    assert.equal(quoted.backend.sent('/payouts/quote/submit').length, 1);
    quoted.close();
  });

  it('pays a bank recipient from a sub account through the bank account opened on it', async () => {
    const stage = await Stage.open({ start: { section: 'send', intent: 'acc_inv1042' } });
    await stage.toSigning([down, down], '40', [enter, enter]);
    assert.match(stage.frame(), /Paid through\s+US · ach · USD · bnk_usacc_inv1042/);
    assert.match(stage.frame(), /refused unless it debits exactly 40\.00 USDC/);
    await stage.press(enter);
    await stage.wait(300);
    const [open] = stage.backend.sent('/payouts/quote');
    assert.deepEqual(
      { sourceAccount: open.body?.sourceAccount, bankId: open.body?.bankAccountId },
      { sourceAccount: 'acc_inv1042', bankId: 'bnk_usacc_inv1042' },
    );
    assert.match(stage.frame(), /✓ Settle\s+done/);
    stage.close();
  });

  it('stops before review when the sub account has no bank account, and points to Deposit', async () => {
    const stage = await Stage.open({ start: { section: 'send', intent: 'acc_inv2077' } });
    await stage.press(down, down, enter);
    await stage.type('40');
    await stage.press(enter, enter, enter);
    await stage.wait(200);
    assert.match(stage.frame(), /THIS SUB ACCOUNT HAS NO BANK ACCOUNT FOR THIS PAYMENT/);
    assert.doesNotMatch(stage.frame(), /REVIEW/);
    await stage.press(enter);
    assert.equal(stage.backend.sent('/payouts/quote').length, 0);
    await stage.press('d');
    await stage.wait(200);
    assert.match(stage.frame(), /DEPOSIT INTO INVESTOR-2077 · USDC/);
    stage.close();
  });

  it('offers the main account only the bank accounts of the balance that pays', async () => {
    const stage = await Stage.open({ start: { section: 'send', intent: 'EURC' } });
    await stage.press(down, down, enter);
    await stage.type('40');
    await stage.press(enter, enter, enter);
    await stage.wait(200);
    assert.match(stage.frame(), /THE MAIN EURC ACCOUNT HAS NO BANK ACCOUNT FOR THIS PAYMENT/);
    assert.match(stage.frame(), /Main account · EURC has none that can pay Ardenne/);
    assert.equal(stage.backend.sent('/payouts/quote').length, 0);
    stage.close();
  });

  it('is backed by an API that enforces the bank rule for account sources', async () => {
    const { own } = DemoBackend.desk({ now: () => Stage.NOW }).desk.hevn;
    const book = (sourceAccount: 'USDC' | 'EURC' | `acc_${string}`, bankAccountId: string | undefined) =>
      own.payouts.quote({ contactId: 'ct_ardenne', amount: 10, sourceAccount, bankAccountId });
    await assert.rejects(book('acc_inv1042', undefined), { status: 422, code: 'payout_bank_required' });
    await assert.rejects(book('acc_inv1042', 'bnk_eu'), { status: 409, code: 'payout_bank_mismatch' });
    await assert.rejects(book('USDC', 'bnk_usacc_inv1042'), { status: 409, code: 'payout_bank_mismatch' });
    await assert.rejects(book('EURC', 'bnk_eu'), {
      code: 'payout_bank_mismatch',
      details: { sourceAccount: 'EURC', ownerAccount: 'USDC', ownerAccountId: null, bankAccountId: 'bnk_eu' },
    });
    assert.match((await book('acc_inv1042', 'bnk_usacc_inv1042')).quoteId, /^po_demo/);
    await assert.rejects(book('USDC', undefined), { status: 422, code: 'payout_bank_required' });
    await assert.rejects(book('USDC', 'bnk_nope'), { status: 400, code: 'invalid_request' });
    assert.match((await book('USDC', 'bnk_eu')).quoteId, /^po_demo/);
    assert.match(
      Failure.line(new HevnApiError(422, DemoBackend.refusal('payout_bank_required', 'x'))),
      /^A payout to a bank recipient must name the bank account it goes through \(payout_bank_required, HTTP 422\)$/,
    );
    assert.match(Failure.line(new HevnApiError(409, DemoBackend.refusal('payout_bank_mismatch', 'x'))), /belongs to another of your accounts/);
    const faucet = new HevnApiError(409, {
      error: { code: 'sandbox_faucet_balance_too_high', message: 'x', details: { balance: '3', threshold: '1', token: 'USDC' } },
    });
    assert.match(Failure.line(faucet), /only while your accounts hold less than 1 USDC together/);
    const limit = new HevnApiError(409, {
      error: { code: 'sandbox_account_limit_exceeded', message: 'The sandbox opens at most 20 sub accounts per account; this account already has 20.' },
    });
    assert.match(
      Failure.line(limit),
      /^The sandbox opens at most 20 sub accounts per account; this account already has 20\. \(sandbox_account_limit_exceeded, HTTP 409\)$/,
    );
    const busy = new HevnApiError(409, {
      error: { code: 'conflict', message: 'Retry the identical call, or use a new key for a different one.', details: { retryable: true } },
    });
    assert.match(
      Failure.line(busy),
      /^Retry the identical call, or use a new key for a different one\. The same request can be retried\. \(conflict, HTTP 409\)$/,
    );
    const provider = new HevnApiError(503, {
      error: { code: 'provider_unavailable', message: 'The balance could not be read.', details: { retryable: true } },
    });
    assert.match(Failure.line(provider), /The same request can be retried\. \(provider_unavailable, HTTP 503\)$/);
  });

  it('will not offer to sign a bank payout that could not be priced', async () => {
    const stage = await Stage.open({
      start: { section: 'send' },
      prepare: (backend) => backend.script.quotes.push([422, DemoBackend.refusal('payout_not_available', 'No price for this method')]),
    });
    await stage.toSigning(TO_BANK, '4200.5', [enter, enter]);
    await stage.press(enter);
    assert.match(stage.frame(), /No price for this method \(payout_not_available, HTTP 422\)/);
    assert.doesNotMatch(stage.frame(), /Sign with your signing key/);
    assert.equal(stage.backend.sent('/payouts/quote/submit').length, 0);
    stage.close();
  });

  it('does not promise a minimum when the bank sets the final amount', async () => {
    const { desk } = DemoBackend.desk({ now: () => Stage.NOW });
    const { accounts } = await desk.holdings();
    const { items } = await desk.contacts();
    const source = accounts.find((account) => account.ref === 'USDC')!;
    const contact = items.find((entry) => entry.id === 'ct_ardenne')!;
    const [option] = (await desk.routes(contact, '40')).options;
    const priced = await desk.price({ kind: 'payout', source, contact, amount: '40', option, bank: { bankId: 'bnk_eu', label: 'EU' } });
    assert.ok(priced.kind === 'payout');
    const received = (change: Partial<PayoutQuote>) => Orders.received({ ...priced, quote: { ...priced.quote, ...change } });
    assert.equal(received({ estimated: true }), 'about 38.50 EUR, the bank may set the final amount');
    assert.equal(received({ estimated: false }), 'at least 38.50 EUR');
    assert.equal(received({ estimated: undefined }), 'about 38.50 EUR, the bank may set the final amount');
    assert.equal(received({ paymentChannel: 'onchain', toCurrency: 'USDC', toAmount: 40 }), '40.00 USDC');
    const fee = (change: Partial<PayoutQuote>) => Orders.fee({ ...priced, quote: { ...priced.quote, ...change } });
    assert.equal(fee({ feeAmount: 0, toCurrency: 'USDC', toAmount: 40 }), 'none');
    assert.equal(fee({ feeAmount: 0, toCurrency: 'USD', toAmount: 40, minToAmount: 40 }), 'none');
    assert.equal(fee({ feeAmount: 0, toCurrency: 'USD', toAmount: 39, minToAmount: 39 }), 'included in the amount received');
    assert.equal(fee({ paymentChannel: 'onchain', feeAmount: 0, toCurrency: 'USDT', toAmount: 39.7 }), 'included in the amount received');
    assert.doesNotMatch(fee({ feeAmount: 5e-7, toCurrency: 'USD' }), /none/);
    assert.equal(fee({ feeAmount: 2, toCurrency: 'USD' }), '2.00 USDC');
    const conversion = { kind: 'fx' as const, amount: '4.99', feeBps: 50, estimated: false };
    const own = { kind: 'hevn' as const, amount: '2', feeBps: 20, estimated: false };
    assert.equal(fee({ feeAmount: 2, fees: [conversion, own] }), '2.00 USDC + 4.99 USDC for the conversion, inside the rate');
    assert.equal(fee({ feeAmount: 0, fees: [{ ...conversion, estimated: true }] }), '0.00 USDC + about 4.99 USDC for the conversion, inside the rate');
    assert.equal(fee({ feeAmount: 0, giftCredit: '2', fees: [conversion, own] }), '0.00 USDC + 4.99 USDC for the conversion, inside the rate');
    const swift = [
      { ...conversion, amount: '69.744532' },
      { ...own, kind: 'bank_transfer' as const, amount: '21.472873' },
      { ...own, amount: '25' },
    ];
    assert.equal(fee({ feeAmount: 86.476836, fees: swift }), `86.476836 USDC + 29.740569 USDC for the conversion, inside the rate`);
    assert.equal(fee({ feeAmount: 42, fees: [{ ...conversion, amount: '40' }, own] }), '42.00 USDC');
  });

  it('refuses a payout quote that differs from the order before submitting it, from every source', async () => {
    const { desk, backend } = DemoBackend.desk({ now: () => Stage.NOW });
    const { accounts } = await desk.holdings();
    const { items } = await desk.contacts();
    const [ardenne, vault] = ['ct_ardenne', 'ct_vault'].map((id) => items.find((contact) => contact.id === id)!);
    const [main, sub] = ['USDC', 'acc_inv1042'].map((ref) => accounts.find((account) => account.ref === ref)!);
    const [option] = (await desk.routes(ardenne, '40')).options;
    const requests = [
      { kind: 'payout' as const, source: main, contact: vault, amount: '40' },
      { kind: 'payout' as const, source: sub, contact: vault, amount: '40' },
      { kind: 'payout' as const, source: main, contact: ardenne, amount: '40', option, bank: { bankId: 'bnk_eu', label: 'EU' } },
      { kind: 'payout' as const, source: sub, contact: ardenne, amount: '40', option, bank: { bankId: 'bnk_usacc_inv1042', label: 'US' } },
    ];
    for (const request of requests) {
      const priced = await desk.price(request);
      assert.equal(priced.kind, 'payout');
      const changes: Partial<PayoutQuote>[] = [{ fromAmount: 41 }, { contactId: 'ct_other' }, ...(request.option ? [{ toCurrency: 'USD' }] : [])];
      for (const change of changes) {
        const transfer = { ...request, quote: { ...(priced.quote as PayoutQuote), ...change } };
        const result = await desk.send({ transfer, idempotencyKey: JSON.stringify([request, change]) });
        assert.equal(result.outcome, 'unsigned');
        assert.ok(result.outcome === 'unsigned' && result.error instanceof IntentRefused && result.error.code === 'quote_mismatch');
      }
    }
    assert.equal(backend.sent('/payouts/quote/submit').length + backend.sent('/signing/payload').length, 0);
  });

  it('signs nothing when the confirmed quote expired, and asks to price it again', async () => {
    const stage = await Stage.open({
      start: { section: 'send' },
      prepare: (backend) => backend.script.books.push([410, DemoBackend.refusal('quote_expired', 'This quote expired 5 seconds ago. Request a new quote.')]),
    });
    await stage.toSigning(TO_BANK, '4200.5', [enter, enter]);
    await stage.press(enter);
    await stage.wait(300);
    assert.match(stage.frame(), /The price expired before it was signed \(quote_expired, HTTP 410\)/);
    assert.match(stage.frame(), /✗ Verify and sign\s+nothing was signed/);
    assert.deepEqual([stage.backend.sent('/payouts/quote').length, stage.backend.sent('/signing/payload').length], [1, 0]);
    assert.equal(stage.desk.pending, null);
    assert.doesNotMatch(stage.frame(), /retry with the same key/);
    await stage.press('r');
    assert.equal(stage.backend.sent('/payouts/quote/submit').length, 1);
    await stage.press('p');
    await stage.wait(200);
    assert.match(stage.frame(), /REVIEW · PAY ARDENNE/);
    assert.match(stage.frame(), /The price is valid until \d\d:\d\d:\d\d UTC/);
    assert.equal(stage.backend.sent('/payouts/quote').length, 2);
    await stage.press(enter);
    await stage.press(enter);
    await stage.wait(300);
    const [expired, fresh] = stage.backend.sent('/payouts/quote/submit').map((call) => call.body?.quoteId);
    assert.notEqual(expired, fresh);
    assert.equal(stage.backend.sent('/signing/submit').length, 1);
    stage.close();
  });

  it('never offers a new price once a signature was posted, even when the quote then expires', async () => {
    const stage = await Stage.open({ start: { section: 'send' }, prepare: (backend) => backend.script.submits.push('drop') });
    await stage.toSigning(TO_BANK, '4200.5', [enter, enter]);
    await stage.press(enter);
    await stage.wait(300);
    stage.backend.script.prepares.push([410, DemoBackend.refusal('quote_expired', 'This quote expired')]);
    await stage.press('r');
    await stage.wait(300);
    assert.match(stage.frame(), /Outcome unknown/i);
    assert.doesNotMatch(stage.frame(), /price it again/);
    await stage.press('p');
    await stage.wait(200);
    assert.equal(stage.backend.sent('/payouts/quote').length, 1);
    stage.close();
  });

  it('submits the same quote again, with its reference and purpose, when the answer to a submit is lost', async () => {
    const { desk, backend } = DemoBackend.desk({ now: () => Stage.NOW, confirmDeadlineMs: -1 });
    const { accounts } = await desk.holdings();
    const { items } = await desk.contacts();
    const source = accounts.find((account) => account.ref === 'USDC')!;
    const contact = items.find((entry) => entry.id === 'ct_ardenne')!;
    const [option] = (await desk.routes(contact, '40')).options;
    const bank = { bankId: 'bnk_eu', label: 'EU' };
    const transfer = await desk.price({ kind: 'payout', source, contact, amount: '40', option, bank, paymentReference: 'INV-7', purpose: 'services' });
    const order = { transfer, idempotencyKey: 'lost' };
    backend.script.books.push('lost');
    assert.equal((await desk.send(order)).outcome, 'unsigned');
    assert.equal((await desk.send(order)).outcome, 'done');
    const { quoteId } = transfer.quote;
    const body = { quoteId, paymentReference: 'INV-7', purpose: 'services' };
    assert.deepEqual(
      backend.sent('/payouts/quote/submit').map((call) => call.body),
      [body, body],
    );
    assert.deepEqual([backend.sent('/payouts/quote').length, backend.sent('/signing/submit').length], [1, 1]);
  });

  it('rejects any comma visibly, typed or pasted, and stops an amount above the balance', async () => {
    const stage = await Stage.open({ start: { section: 'send' } });
    await stage.press(...TO_SUB, enter);
    await stage.type('1,5');
    assert.match(stage.frame(), /That was not entered\. Use digits and a dot for decimals, no commas/);
    assert.match(stage.frame(), /Amount in USDC\s+15/);
    await stage.press(Stage.KEYS.backspace, Stage.KEYS.backspace);
    await stage.press('1,250');
    assert.match(stage.frame(), /That was not entered/);
    assert.doesNotMatch(stage.frame(), /Amount in USDC\s+1,?250/);
    await stage.type('99999999');
    assert.match(stage.frame(), /The account holds only 48,210\.55/);
    await stage.press(enter);
    assert.equal(stage.backend.calls.filter((call) => call.path === '/moves/quote').length, 0);
    stage.close();
  });
});

describe('unresolved payments', () => {
  it('keeps the outcome unknown when a retry fails before signing, then signs the same payment once it can', async () => {
    const stage = await Stage.open({ start: { section: 'send' }, prepare: (backend) => backend.script.submits.push('drop') });
    await stage.toSigning(TO_SUB, '25');
    await stage.press(enter);
    await stage.wait(300);
    assert.match(stage.frame(), /Outcome unknown/);
    stage.backend.script.prepares.push([500, DemoBackend.refusal('internal_error', 'Try again shortly')]);
    await stage.press('r');
    await stage.wait(300);
    assert.match(stage.frame(), /Outcome unknown/);
    assert.match(stage.frame(), /Last answer: Try again shortly/);
    assert.doesNotMatch(stage.frame(), /nothing was signed|Nothing was signed|back to review/);
    await stage.press(escape, enter);
    assert.match(stage.frame(), /RECEIPT · MOVE BETWEEN YOUR ACCOUNTS/);
    assert.ok(stage.desk.signed.has(String(stage.desk.pending?.idempotencyKey)));
    await stage.press('r');
    await stage.wait(300);
    assert.match(stage.frame(), /● Settled/);
    assert.deepEqual([stage.backend.sent('/moves/quote').length, stage.confirms()], [2, 2]);
    assert.equal(stage.backend.balanceOf('acc_inv1042'), '12505.00');
    assert.equal(stage.desk.pending, null);
    stage.close();
  });

  it('labels a replay of a payment whose confirm answer was lost as signed earlier and never confirms twice', async () => {
    const stage = await Stage.open({ start: { section: 'send' }, prepare: (backend) => backend.script.submits.push('lost') });
    await stage.toSigning(TO_SUB, '25');
    await stage.press(enter);
    await stage.wait(300);
    assert.match(stage.frame(), /Outcome unknown/);
    await stage.press('r');
    await stage.wait(600);
    assert.match(stage.frame(), /● Settled/);
    assert.match(stage.frame(), /Signed as\s+Signed in an earlier attempt of this same payment/);
    assert.doesNotMatch(stage.frame(), /Sent without a signature/);
    assert.equal(stage.confirms(), 1);
    assert.equal(stage.backend.balanceOf('acc_inv1042'), '12505.00');
    stage.close();
  });

  it('shows an accepted payment that settles slowly as submitted and follows it with one loop', async () => {
    const stage = await Stage.open({ start: { section: 'send' }, demo: { readsToSettle: 4 } });
    await stage.toSigning(TO_SUB, '25');
    await stage.press(enter);
    await stage.wait(250);
    assert.match(stage.frame(), /Submitted, still settling/);
    assert.match(stage.frame(), /Settle\s+still settling/);
    assert.doesNotMatch(stage.frame(), /Outcome unknown/);
    await stage.wait(900);
    assert.match(stage.frame(), /● Settled/);
    assert.equal(stage.confirms(), 1);
    assert.equal(stage.backend.calls.filter((call) => call.method === 'GET' && call.path.startsWith('/transactions/')).length, 4);
    stage.close();
  });

  it('keeps the order through a resize below the minimum while it is being sent', async () => {
    const stage = await Stage.open({ start: { section: 'send' }, demo: { delayMs: 120 } });
    await stage.wait(600);
    await stage.toSigning(TO_SUB, '25');
    await stage.wait(300);
    await stage.press(enter);
    await stage.wait(60);
    stage.resize(60, 18);
    await stage.wait(150);
    assert.match(stage.frame(), /needs a larger terminal/);
    assert.match(stage.frame(), /A payment is in progress and is kept/);
    stage.resize(120, 36);
    await stage.wait(1500);
    assert.match(stage.frame(), /RECEIPT · MOVE BETWEEN YOUR ACCOUNTS/);
    assert.match(stage.frame(), /● Settled/);
    assert.match(stage.frame(), new RegExp(`Request key\\s+${[...stage.desk.signed][0]}`));
    assert.deepEqual([stage.backend.sent('/moves/quote/submit').length, stage.confirms()], [1, 1]);
    stage.close();
  });

  it('asks before quitting with an unresolved payment and leaves its key behind on exit', async () => {
    const stage = await Stage.open({ start: { section: 'send' }, prepare: (backend) => backend.script.submits.push('drop') });
    await stage.toSigning(TO_SUB, '25');
    await stage.press(enter);
    await stage.wait(300);
    const key = String([...stage.desk.signed][0]);
    await stage.press('q');
    assert.match(stage.frame(), /A payment is not resolved yet/);
    assert.match(stage.frame(), new RegExp(`Request key ${key}`));
    await stage.press('n');
    assert.match(stage.frame(), /Outcome unknown/);
    await stage.press(Stage.KEYS.ctrlC);
    assert.match(stage.frame(), /A payment is not resolved yet/);
    await stage.press('y');
    assert.deepEqual(stage.desk.farewell(), [
      'An unresolved payment was left open: 25.00 USDC from Main account to investor-1042 (USDC). A signature was posted and its outcome is unknown.',
      `Request key: ${key}`,
      'Check Activity before sending it again.',
    ]);
    stage.close();
  });

  it('has nothing to say on exit when no payment is open', async () => {
    const stage = await Stage.open({ start: { section: 'send' } });
    await stage.toSigning(TO_SUB, '25');
    await stage.press(enter);
    await stage.wait(300);
    assert.deepEqual(stage.desk.farewell(), []);
    stage.close();
  });
});

describe('bank accounts', () => {
  it('stops a bank payout from the main account that has no bank account to go through', async () => {
    const stage = await Stage.open({ start: { section: 'send' }, prepare: (backend) => (backend.script.capabilityBank = null) });
    await stage.press(...TO_BANK, enter);
    await stage.type('4200.5');
    await stage.press(enter, enter, enter);
    await stage.wait(200);
    assert.match(stage.frame(), /THE MAIN USDC ACCOUNT HAS NO BANK ACCOUNT FOR THIS PAYMENT/);
    await stage.press(enter);
    assert.equal(stage.backend.sent('/payouts/quote').length, 0);
    stage.close();
  });

  it('reports a failed read of a sub account’s bank accounts as an error, not as having none', async () => {
    const stage = await Stage.open({
      start: { section: 'send', intent: 'acc_inv1042' },
      prepare: (backend) => backend.script.banks.push([500, DemoBackend.refusal('internal_error', 'Upstream is down')]),
    });
    await stage.press(down, down, enter);
    await stage.type('40');
    await stage.press(enter, enter, enter);
    await stage.wait(200);
    assert.match(stage.frame(), /COULD NOT LOAD/);
    assert.match(stage.frame(), /Upstream is down/);
    assert.doesNotMatch(stage.frame(), /NO BANK ACCOUNT/);
    stage.close();
  });

  it('scopes bank details to the account: the main account never shows a sub account’s', async () => {
    const stage = await Stage.open({ start: { section: 'deposit', intent: 'USDC' } });
    await stage.wait(150);
    assert.match(stage.frame(), /Account number\s+9800417265/);
    assert.doesNotMatch(stage.frame(), /ACME-1042/);
    const { accounts } = await stage.desk.holdings();
    const main = await stage.desk.banks(accounts[0]);
    const sub = await stage.desk.banks(accounts.find((row) => row.ref === 'acc_inv1042')!);
    assert.deepEqual(
      main.map((rail) => [rail.id, rail.accountId]),
      [
        ['bnk_us', null],
        ['bnk_eu', null],
        [null, null],
      ],
    );
    assert.deepEqual(
      sub.map((rail) => [rail.product, rail.opened, rail.id]),
      [
        ['us', true, 'bnk_usacc_inv1042'],
        ['eu', false, null],
        ['uk', false, null],
      ],
    );
    stage.close();
  });
});

describe('other mutations', () => {
  it('opens a sub account by label and asset, and a retry repeats the same request', async () => {
    const stage = await Stage.open({
      start: { section: 'accounts', intent: 'new' },
      prepare: (backend) => backend.script.accounts.push([503, DemoBackend.refusal('service_unavailable', 'Try again shortly')]),
    });
    await stage.type('investor-3001');
    await stage.press(enter, enter);
    await stage.wait(300);
    assert.match(stage.frame(), /Try again shortly \(service_unavailable, HTTP 503\)/);
    await stage.press('r');
    await stage.wait(300);
    const calls = stage.backend.sent('/user/accounts');
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0].body, { kind: 'sub', label: 'investor-3001', asset: 'USDC' });
    assert.deepEqual(calls.at(-1)?.body, calls[0].body);
    assert.match(stage.frame(), /INVESTOR-3001 · USDC/);
    stage.close();
  });
});

describe('sandbox verification', () => {
  it('verifies the own account from the Sandbox section and the bank details open', async () => {
    const stage = await Stage.open({ start: { section: 'deposit', intent: 'USDC' }, demo: { unverified: true } });
    await stage.wait(150);
    assert.match(stage.frame(), /US · ach · USD\s+● Preparing/);
    assert.match(stage.frame(), /Waits on\s+The account is not verified yet/);
    assert.match(stage.frame(), /Sandbox: verify this account yourself with \/verify\./);
    await stage.press('/');
    await stage.type('verify');
    await stage.press(enter);
    await stage.wait(300);
    assert.deepEqual(stage.backend.sent('/sandbox/kyb/status')[0].body, { status: 'approved' });
    assert.match(stage.frame(), /Account verified/);
    await stage.press(enter);
    await stage.wait(200);
    assert.match(stage.frame(), /US · ach · USD\s+● Active/);
    assert.match(stage.frame(), /Account number\s+9800417265/);
    stage.close();
  });

  it('has no verify command in production', () => {
    assert.equal(
      Commands.available(true).some((command) => command.name === 'verify'),
      false,
    );
  });
});

describe('rules and helpers', () => {
  const row = (ref: string, kind: AccountRow['kind'], token: string, address: string): AccountRow => ({
    ref: ref as AccountRow['ref'],
    kind,
    token,
    label: ref,
    address,
    balance: '100',
  });
  const main = row('USDC', 'main', 'USDC', DemoBackend.WALLET);
  const sub = row('acc_a', 'sub', 'USDC', SUB_ADDRESS);
  const quote: SwapQuote = {
    quoteId: 'sw_1',
    fromAmount: 5,
    fromCurrency: 'USDC',
    toAmount: 4.9,
    toCurrency: 'EURC',
    rate: 0.98,
    feeAmount: 0.01,
    feeCurrency: 'USDC',
    minToAmount: 4.8,
    expiresAt: null,
    solver: 'demo',
    estimated: true,
    allQuotes: [],
  };
  const bank = { id: 'ct_b', name: 'Bank', isExternal: true, createdAt: '', bank: { method: 'sepa' } } as Contact;
  const vault = {
    id: 'ct_v',
    name: 'Vault',
    isExternal: true,
    createdAt: '',
    crypto: { chain: 'base', token: 'USDC', address: '0x52e7B0a9C3d418F6a07E2b95D1c8A4f306B9e7D1' },
  } as Contact;
  const option = { method: 'sepa', currency: 'EUR' } as RouteOption;
  const payout: PayoutQuote = {
    quoteId: 'po_1',
    paymentChannel: 'iban',
    fromAmount: 5,
    fromCurrency: 'USDC',
    toAmount: 3.5,
    toCurrency: 'EUR',
    rate: 1,
    feeAmount: 1.5,
    feeCurrency: 'USDC',
    minToAmount: null,
    expiresAt: null,
    contactId: null,
    depositAddress: null,
    depositToken: 'USDC',
    recipientAddress: null,
    paymentReference: null,
  };

  it('allows only a debit wherever the destination is known, and pins the quote elsewhere', () => {
    assert.deepEqual(Desk.expectation({ kind: 'move', source: main, destination: sub, amount: '5', quote }), {
      debit: { token: 'USDC', amount: '5', from: DemoBackend.WALLET, address: SUB_ADDRESS },
      intent: undefined,
      allow: ['debit'],
      quote: { fromAmount: '5', toAmount: '5' },
    });
    assert.deepEqual(Desk.expectation({ kind: 'payout', source: main, contact: vault, amount: '5', quote: payout }).allow, ['debit']);
    assert.deepEqual(Desk.expectation({ kind: 'payout', source: sub, contact: bank, amount: '5', option, quote: payout }).allow, ['debit']);
    assert.deepEqual(Desk.expectation({ kind: 'payout', source: main, contact: bank, amount: '5', option, quote: payout }), {
      debit: { token: 'USDC', from: DemoBackend.WALLET, address: undefined },
      intent: { smartWallet: DemoBackend.WALLET },
      allow: undefined,
      quote: { fromAmount: '5', toCurrency: 'EUR' },
    });
    assert.deepEqual(Desk.expectation({ kind: 'move', source: main, destination: row('EURC', 'main', 'EURC', DemoBackend.WALLET), amount: '5', quote }).quote, {
      fromAmount: '5',
      fromCurrency: 'USDC',
      toCurrency: 'EURC',
      minToAmount: 4.8,
      maxFeeAmount: 0.01,
    });
  });

  it('offers token accounts as sources, never bank balances, and keeps moves inside one token', () => {
    const accounts = [
      main,
      row('EURC', 'main', 'EURC', DemoBackend.WALLET),
      row('FDIC_USD', 'main', 'FDIC_USD', DemoBackend.WALLET),
      sub,
      row('acc_rd', 'sub', 'RD', SUB_ADDRESS),
    ];
    assert.deepEqual(
      Desk.sources(accounts).map((account) => account.ref),
      ['USDC', 'EURC', 'acc_a', 'acc_rd'],
    );
    assert.deepEqual(
      Desk.destinations(accounts, accounts[4]).map((account) => account.ref),
      [],
    );
    assert.deepEqual(
      Desk.destinations(accounts, sub).map((account) => account.ref),
      ['USDC'],
    );
  });

  it('validates and formats amounts as decimal strings', () => {
    assert.equal(Amount.problem('12.5'), null);
    assert.match(String(Amount.problem('1.2345678')), /up to 6 decimals/);
    assert.match(String(Amount.problem('0')), /greater than zero/);
    assert.match(String(Amount.problem('10.01', '10')), /holds only 10\.00/);
    assert.equal(Money.show('1234567.5'), '1,234,567.50');
    assert.equal(Money.show('0.123456'), '0.123456');
    assert.equal(Money.sum(['0.1', '0.2', '-0.05']), '0.25');
    assert.equal(Money.typed('12', '.'), '12.');
    assert.equal(Money.typed('1', ','), null);
    assert.equal(Money.typed('', '1,250.50'), null);
    assert.equal(Money.typed('', '1,25'), null);
    assert.equal(Money.typed('12.123456', '7'), null);
    assert.equal(Money.portion('100.50', 1, 2), '50.25');
  });

  it('builds the flow chart only from enough real transactions', () => {
    const rows = new DemoBackend({ now: () => Stage.NOW }).rows as never[];
    assert.equal(Flow.series(rows.slice(0, 2), Stage.NOW), null);
    const flow = Flow.series(rows, Stage.NOW);
    assert.equal(flow?.totalOut, '12680.400000');
    assert.equal(Math.max(...(flow?.incoming ?? [])), 8);
  });

  it('reads settings strictly and never loads an env file on its own', () => {
    assert.throws(() => Launch.settings({ HEVN_ENV: 'prod', HEVN_API_KEY: 'k' }), /HEVN_ENV must be sandbox or production, not "prod"/);
    assert.throws(() => Launch.settings({}), /HEVN_API_KEY is not set/);
    assert.deepEqual(Launch.settings({ HEVN_API_KEY: 'k', HEVN_ACCOUNT: 'cl_1', HEVN_API_URL: 'http://localhost:8010/api/v1', HEVN_PRIVY_APP_ID: 'x' }), {
      account: 'cl_1',
      overrides: ['API', 'signing app'],
    });
    assert.equal(Launch.envFile(['--no-motion']), null);
    assert.throws(() => Launch.envFile(['--env-file', './no-such-file.env']), /does not exist/);
    assert.throws(() => Launch.envFile(['--env-file=./.env']), /Unknown option --env-file=/);
    assert.throws(() => Launch.envFile(['--prod']), /Unknown option --prod/);
  });

  it('claims the destination only where it is pinned and sizes the prompt for wrapped rows', () => {
    assert.match(
      Orders.guarantee({ kind: 'move', source: main, destination: sub, amount: '5', quote }),
      /debits exactly 5\.00 USDC from this account to the destination above\.$/,
    );
    assert.match(
      Orders.guarantee({ kind: 'payout', source: sub, contact: bank, amount: '5', option, quote: payout }),
      /debits exactly 5\.00 USDC from this account\.$/,
    );
    assert.match(Orders.guarantee({ kind: 'payout', source: main, contact: bank, amount: '5', option, quote: payout }), /as quoted by HEVN/);
    assert.equal(Orders.height(['title'], [['To', 'x'.repeat(10)]], 40), 8);
    assert.equal(Orders.height(['title'.repeat(20)], [['To', 'x'.repeat(60)]], 40), 12);
  });

  it('ranks palette matches and reads terminal capabilities from the environment', () => {
    assert.equal(Commands.search(Commands.available(false), '/dep')[0].name, 'deposit');
    assert.equal(Commands.search(Commands.available(false), 'zzz').length, 0);
    assert.equal(Commands.available(true).length, 11);
    assert.deepEqual(Terminal.detect({ NO_COLOR: '1', LANG: 'en_US.UTF-8' }, ['--no-motion']), { color: false, unicode: true, motion: false });
    assert.equal(Terminal.detect({ LANG: 'en_US.UTF-8', HEVN_NO_MOTION: '1' }, []).motion, false);
  });
});
