import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ApiKey, Hevn, HevnApiError, IntentRefused, PublicKeys, SigningKey, type Fetch, type HevnOptions, type SigningPayload } from '../src/index.ts';

import {
  CONTACT_ID,
  DIGEST,
  EXTERNAL_ID,
  EXTERNAL_WALLET,
  NOW,
  QUOTE_ID,
  RECIPIENT,
  REQUEST_EXPIRY,
  SECOND_SUB_ID,
  SECOND_SUB_WALLET,
  SMART_WALLET,
  SUB_ID,
  SUB_WALLET,
  messagePayload,
  operation,
  payoutQuote,
  prepared,
  subAccount,
  submission,
  swapQuote,
  walletFunding,
} from './fixtures.ts';

interface Call {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: Record<string, unknown> | null;
}

type Answer = { status: number; body?: unknown; headers?: Record<string, string> };
type Handler = (call: Call) => Answer;

function fakeApi(handlers: Record<string, Handler | Handler[]>) {
  const calls: Call[] = [];
  const fetchImpl: Fetch = async (input, init) => {
    const url = new URL(String(input));
    assert.ok(url.pathname.startsWith('/api/v1/'), url.pathname);
    const call: Call = {
      method: init?.method ?? 'GET',
      path: url.pathname.replace('/api/v1', '') + url.search,
      headers: Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>)),
      body: init?.body ? JSON.parse(String(init.body)) : null,
    };
    calls.push(call);
    const route = `${call.method} ${call.path}`;
    const handler = handlers[route];
    const next = Array.isArray(handler) ? handler.shift() : handler;
    if (!next) throw new Error(`unexpected ${route}`);
    const answer = next(call);
    return new Response(answer.body === undefined ? null : JSON.stringify(answer.body), { status: answer.status, headers: answer.headers });
  };
  return { calls, fetchImpl, routes: () => calls.map((call) => `${call.method} ${call.path}`) };
}

const API_KEY = 'hk_test_0123456789abcdef';
const signingKey = SigningKey.generate();
const ok =
  (body: unknown): Handler =>
  () => ({ status: 200, body });
const fail =
  (status: number, code: string, details: Record<string, unknown> = {}): Handler =>
  () => ({
    status,
    body: { error: { code, message: code, details } },
  });

function hevn(fetchImpl: Fetch, options: Partial<HevnOptions> = {}): Hevn {
  return new Hevn({
    apiKey: API_KEY,
    signingKey,
    environment: 'sandbox',
    fetch: fetchImpl,
    now: () => NOW,
    sleep: async () => undefined,
    ...options,
  });
}

const WALLETS: Handler = ok({
  accounts: [],
  wallets: [
    {
      accountId: SMART_WALLET,
      chainId: 'base',
      walletType: 'base-aa-wallet',
      balanceUsd: 10,
      rawBalance: '10000000',
      balanceByToken: { USDC: '10000000' },
      custodial: false,
    },
  ],
  evmAddress: null,
  privyAddress: null,
});
const CONFIRMED: Handler = ok({ quoteId: QUOTE_ID, status: 'confirmed', transactionId: 'tx-1', paymentChannel: 'onchain' });

function signingHandlers(signing: SigningPayload | Handler[], submitted: Handler | Handler[] = ok({ status: 'submitted', userOperationHash: '0xabc' })) {
  return {
    'POST /signing/payload': Array.isArray(signing) ? signing : [ok(signing)],
    'POST /signing/submit': Array.isArray(submitted) ? submitted : [submitted],
  };
}

describe('Hevn requests', () => {
  it('sends the API key as a bearer, acts for its own account without a header, and names another account in X-Hevn-Account', async () => {
    const { calls, fetchImpl } = fakeApi({ 'GET /user': ok({ id: 'u1' }) });
    await hevn(fetchImpl).own.profile();
    await hevn(fetchImpl, { account: 'cl_7YQ2Kf3mN8' }).own.profile();
    await hevn(fetchImpl).clients.client('cl_abc').profile();
    await hevn(fetchImpl).account('5b1c3e0a-9d44-4c1f-8e07-2f6a1d9b7c35').profile();
    assert.equal(calls[0]!.headers.authorization, `Bearer ${API_KEY}`);
    assert.equal(calls[0]!.headers['x-hevn-account'], undefined);
    assert.deepEqual(
      calls.slice(1).map((call) => call.headers['x-hevn-account']),
      ['cl_7YQ2Kf3mN8', 'cl_abc', '5b1c3e0a-9d44-4c1f-8e07-2f6a1d9b7c35'],
    );
    assert.throws(() => hevn(fetchImpl).clients.client('ct_1'), TypeError);
    assert.throws(() => hevn(fetchImpl).account('x; drop'), TypeError);
  });

  it('reads the API key and the signing key from the environment', () => {
    process.env.HEVN_API_KEY = API_KEY;
    process.env.HEVN_SIGNING_KEY_PEM = signingKey.toPem();
    try {
      assert.equal(ApiKey.fromEnv().authorization(), `Bearer ${API_KEY}`);
      assert.equal(SigningKey.fromEnv().publicKey, signingKey.publicKey);
      assert.ok(new Hevn({ environment: 'sandbox' }).apiKey instanceof ApiKey);
      assert.ok(!String(ApiKey.fromEnv()).includes(API_KEY));
    } finally {
      delete process.env.HEVN_API_KEY;
      delete process.env.HEVN_SIGNING_KEY_PEM;
    }
    assert.throws(() => new Hevn({ environment: 'sandbox' }), /HEVN_API_KEY/);
    assert.equal(SigningKey.fromEnvIfSet(), undefined);
  });

  it('surfaces the unified error envelope with its code, details, request id and field errors', async () => {
    const { fetchImpl } = fakeApi({
      'POST /user/contacts': () => ({
        status: 422,
        body: {
          error: { code: 'validation_failed', message: 'The request body is invalid.', details: { fields: [{ field: 'bank.bankName', code: 'missing' }] } },
        },
        headers: { 'x-request-id': 'req-1' },
      }),
    });
    const error = await hevn(fetchImpl)
      .own.contacts.create({ name: 'x' })
      .catch((caught: unknown) => caught);
    assert.ok(error instanceof HevnApiError);
    assert.equal(error.status, 422);
    assert.equal(error.code, 'validation_failed');
    assert.equal(error.requestId, 'req-1');
    assert.deepEqual(error.fields, [{ field: 'bank.bankName', code: 'missing' }]);
    assert.equal(error.retryable, false);
  });

  it('retries a rate limit on any call, and a provider outage only where a repeat is safe', async () => {
    const waits: number[] = [];
    const sleep = async (ms: number) => void waits.push(ms);
    const { routes, fetchImpl } = fakeApi({
      'GET /user': [fail(429, 'rate_limited'), fail(503, 'provider_unavailable'), ok({ id: 'u1' })],
      'POST /user/contacts': [fail(503, 'provider_unavailable')],
      'POST /partner/clients': [fail(503, 'provider_unavailable'), () => ({ status: 202, body: { id: 'cl_new', status: 'provisioning' } })],
    });
    const client = hevn(fetchImpl, { sleep });
    assert.equal((await client.own.profile()).id, 'u1');
    await assert.rejects(client.own.contacts.create({ name: 'x' }), (error: HevnApiError) => error.code === 'provider_unavailable' && error.retryable);
    assert.equal((await client.clients.create({ name: 'N', email: 'n@x.io' }, { idempotencyKey: 'client-1' })).id, 'cl_new');
    assert.deepEqual(routes(), ['GET /user', 'GET /user', 'GET /user', 'POST /user/contacts', 'POST /partner/clients', 'POST /partner/clients']);
    assert.equal(waits.length, 3);
  });

  it('waits up to a minute and throws at once when the server asks for longer', async () => {
    const waits: number[] = [];
    const sleep = async (ms: number) => void waits.push(ms);
    const refuse =
      (status: number, code: string, seconds: number): Handler =>
      () => ({ ...fail(status, code, { retryAfter: seconds })({} as Call), headers: { 'retry-after': String(seconds) } });
    const { routes, fetchImpl } = fakeApi({
      'GET /user': [refuse(429, 'rate_limited', 60), ok({ id: 'u1' }), refuse(503, 'provider_unavailable', 3_600)],
      'POST /user/contacts': [refuse(429, 'new_people_limited', 86_000)],
    });
    const client = hevn(fetchImpl, { sleep });
    assert.equal((await client.own.profile()).id, 'u1');
    await assert.rejects(
      client.own.contacts.create({ name: 'x' }),
      (error: HevnApiError) => error.code === 'new_people_limited' && error.details.retryAfter === 86_000,
    );
    await assert.rejects(client.own.profile(), (error: HevnApiError) => error.status === 503);
    assert.deepEqual(routes(), ['GET /user', 'GET /user', 'POST /user/contacts', 'GET /user']);
    assert.deepEqual(waits, [60_000]);
  });

  it('gives the wait from the header when the refusal has no details', async () => {
    const { routes, fetchImpl } = fakeApi({
      'POST /partner/clients': [
        () => ({ ...fail(429, 'client_creation_rate_limited')({} as Call), headers: { 'retry-after': '3400' } }),
        fail(409, 'conflict'),
      ],
    });
    const client = hevn(fetchImpl);
    await assert.rejects(
      client.clients.create({ name: 'N', email: 'n@x.io' }),
      (error: HevnApiError) => error.code === 'client_creation_rate_limited' && error.details.retryAfter === 3_400,
    );
    await assert.rejects(client.clients.create({ name: 'N', email: 'n@x.io' }), (error: HevnApiError) => !('retryAfter' in error.details));
    assert.equal(routes().length, 2);
  });
});

describe('own.payouts.send', () => {
  it('quotes, submits, verifies the operation against the deposit address, signs it and reads the status', async () => {
    const { calls, routes, fetchImpl } = fakeApi({
      'POST /payouts/quote': ok(payoutQuote()),
      'POST /payouts/quote/submit': ok(submission()),
      'GET /user/accounts?include=wallets': WALLETS,
      ...signingHandlers(prepared(operation())),
      [`GET /transactions/${QUOTE_ID}/status`]: CONFIRMED,
    });
    const { quote, receipt } = await hevn(fetchImpl).own.payouts.send({ contactId: CONTACT_ID, amount: 5, paymentReference: 'INV-1' });
    assert.equal(quote.quoteId, QUOTE_ID);
    assert.equal(receipt.status, 'confirmed');
    assert.deepEqual(routes(), [
      'POST /payouts/quote',
      'POST /payouts/quote/submit',
      'GET /user/accounts?include=wallets',
      'POST /signing/payload',
      'POST /signing/submit',
      `GET /transactions/${QUOTE_ID}/status`,
    ]);
    assert.deepEqual(calls[1]!.body, { quoteId: QUOTE_ID, paymentReference: 'INV-1' });
    assert.deepEqual(calls[3]!.body, { intent: { kind: 'payout', quoteId: QUOTE_ID }, requestExpiry: REQUEST_EXPIRY, signingPublicKey: signingKey.publicKey });
    const submitted = calls[4]!.body!;
    assert.equal(submitted.approvalId, '3f1d2c9e-8b7a-4c5d-9e0f-1a2b3c4d5e6f');
    assert.equal(submitted.signingPublicKey, signingKey.publicKey);
    assert.ok(PublicKeys.verifies(signingKey.publicKey, String(submitted.userAuthorizationSignature), Buffer.from(prepared(operation()).payload, 'base64')));
  });

  it('never submits a signature for an operation that pays another address than the deposit address', async () => {
    const { routes, fetchImpl } = fakeApi({
      'POST /payouts/quote': ok(payoutQuote()),
      'POST /payouts/quote/submit': ok(submission()),
      'GET /user/accounts?include=wallets': WALLETS,
      ...signingHandlers(prepared(operation({ to: EXTERNAL_WALLET }), { recipient: EXTERNAL_WALLET })),
    });
    await assert.rejects(hevn(fetchImpl).own.payouts.send({ contactId: CONTACT_ID, amount: 5 }), IntentRefused);
    assert.ok(!routes().includes('POST /signing/submit'));
  });

  it('refuses a debit of more than the quote debits, unless the caller expects that amount', async () => {
    const handlers = () => ({
      'POST /payouts/quote': ok(payoutQuote({ fromAmount: 4 })),
      'POST /payouts/quote/submit': ok(submission()),
      'GET /user/accounts?include=wallets': WALLETS,
      ...signingHandlers(prepared(operation())),
      [`GET /transactions/${QUOTE_ID}/status`]: CONFIRMED,
    });
    await assert.rejects(
      hevn(fakeApi(handlers()).fetchImpl).own.payouts.send({ contactId: CONTACT_ID, amount: 4 }),
      (error: IntentRefused) => error.details.field === 'amount',
    );
    await hevn(fakeApi(handlers()).fetchImpl).own.payouts.send({ contactId: CONTACT_ID, amount: 4 }, { debit: { amount: '5' } });
  });

  it('refuses a quote that debits another amount than the one asked, before submitting or signing it', async () => {
    const { routes, fetchImpl } = fakeApi({
      'POST /payouts/quote': ok(payoutQuote({ fromAmount: 500 })),
      'POST /payouts/quote/submit': ok(submission()),
      'GET /user/accounts?include=wallets': WALLETS,
      ...signingHandlers(prepared(operation())),
    });
    await assert.rejects(
      hevn(fetchImpl).own.payouts.send({ contactId: CONTACT_ID, amount: 5 }, { debit: { amount: '500' } }),
      (error: IntentRefused) => error.code === 'quote_mismatch' && error.details.field === 'fromAmount',
    );
    assert.ok(!routes().includes('POST /payouts/quote/submit'));
    assert.ok(!routes().includes('POST /signing/submit'));
  });

  it('prepares again when the approval is no longer usable, and reads the status when the payment was already sent', async () => {
    const { routes, fetchImpl } = fakeApi({
      'POST /payouts/quote': ok(payoutQuote()),
      'POST /payouts/quote/submit': ok(submission()),
      'GET /user/accounts?include=wallets': WALLETS,
      ...signingHandlers([ok(prepared(operation())), ok(prepared(operation()))], [fail(409, 'approval_unavailable'), fail(409, 'payment_already_sent')]),
      [`GET /transactions/${QUOTE_ID}/status`]: CONFIRMED,
    });
    const { receipt } = await hevn(fetchImpl).own.payouts.send({ contactId: CONTACT_ID, amount: 5 });
    assert.equal(receipt.status, 'confirmed');
    assert.equal(routes().filter((route) => route === 'POST /signing/payload').length, 2);
  });

  it('answers a payout filed for approval instead of signed, and refuses without a signing key', async () => {
    const proposal = { id: 'p1', kind: 'transfer', status: 'pending', createdAt: '2026-12-12T10:00:00Z' };
    const { fetchImpl } = fakeApi({
      'POST /payouts/quote': ok(payoutQuote()),
      'POST /payouts/quote/submit': ok(submission()),
      'GET /user/accounts?include=wallets': WALLETS,
      'POST /signing/payload': ok({ outcome: 'proposal', proposal, repeatIntent: false }),
    });
    const { receipt } = await hevn(fetchImpl).own.payouts.send({ contactId: CONTACT_ID, amount: 5 }, {}, { proposalId: 'dual-1' });
    assert.equal(receipt.status, 'proposed');
    assert.deepEqual(receipt.proposal, proposal);

    const unsigned = fakeApi({
      'POST /payouts/quote': ok(payoutQuote()),
      'POST /payouts/quote/submit': ok(submission()),
      'GET /user/accounts?include=wallets': WALLETS,
    });
    await assert.rejects(
      hevn(unsigned.fetchImpl, { signingKey: undefined }).own.payouts.send({ contactId: CONTACT_ID, amount: 5 }),
      (error: IntentRefused) => error.code === 'authorization_kind' && error.details.quoteId === QUOTE_ID,
    );
  });

  it('pays from a sub account only with an operation its own address sends', async () => {
    const handlers = (signing: SigningPayload) => ({
      'POST /payouts/quote': ok(payoutQuote()),
      'POST /payouts/quote/submit': ok(submission()),
      [`GET /user/accounts/${SUB_ID}`]: ok(subAccount()),
      ...signingHandlers(signing),
      [`GET /transactions/${QUOTE_ID}/status`]: CONFIRMED,
    });
    await hevn(fakeApi(handlers(prepared(operation({ from: SUB_WALLET })))).fetchImpl).own.payouts.send({
      contactId: CONTACT_ID,
      amount: 5,
      sourceAccount: SUB_ID,
    });
    await assert.rejects(
      hevn(fakeApi(handlers(prepared(operation()))).fetchImpl).own.payouts.send({ contactId: CONTACT_ID, amount: 5, sourceAccount: SUB_ID }),
      (error: IntentRefused) => error.details.field === 'sender',
    );
  });

  it('signs a signed-message payout as the replay-safe wrap for the main wallet, and refuses a mode it cannot check or was not allowed', async () => {
    const { calls, fetchImpl } = fakeApi({
      'POST /payouts/quote': ok(payoutQuote()),
      'POST /payouts/quote/submit': ok(submission({ mode: 'message_signature', digest: DIGEST, depositAddress: null })),
      'GET /user/accounts?include=wallets': WALLETS,
      ...signingHandlers(messagePayload(), ok({ status: null, userOperationHash: null, quoteExecution: { status: 'processing', executionContract: null } })),
      [`GET /transactions/${QUOTE_ID}/status`]: CONFIRMED,
    });
    const { receipt } = await hevn(fetchImpl).own.payouts.send({ contactId: CONTACT_ID, amount: 5 });
    assert.equal(receipt.execution?.status, 'processing');
    assert.deepEqual(calls[3]!.body!.intent, { kind: 'quote_signature', quoteId: QUOTE_ID, family: 'payout' });

    const debit = fakeApi({ 'POST /payouts/quote': ok(payoutQuote()), 'POST /payouts/quote/submit': ok(submission()) });
    await assert.rejects(
      hevn(debit.fetchImpl).own.payouts.send({ contactId: CONTACT_ID, amount: 5 }, { allow: ['intent'] }),
      (error: IntentRefused) => error.code === 'authorization_kind',
    );

    const routed = fakeApi({ 'POST /payouts/quote': ok(payoutQuote()), 'POST /payouts/quote/submit': ok(submission({ mode: 'transaction' })) });
    await assert.rejects(
      hevn(routed.fetchImpl).own.payouts.send({ contactId: CONTACT_ID, amount: 5 }),
      (error: IntentRefused) => error.code === 'unsupported_mode',
    );
  });

  it('returns the checked transfer of a payout an external account funds, signing nothing', async () => {
    const { routes, fetchImpl } = fakeApi({
      'POST /payouts/quote': ok(payoutQuote({ fromAmount: 250 })),
      'POST /payouts/quote/submit': ok({ ...submission(), executionContract: null, walletFunding: walletFunding() }),
    });
    const sent = await hevn(fetchImpl).own.payouts.send(
      { contactId: CONTACT_ID, amount: 250, sourceAccount: EXTERNAL_ID },
      { transfer: { from: EXTERNAL_WALLET, amount: '250' } },
    );
    assert.equal(sent.funding?.toAddress, RECIPIENT);
    assert.equal(sent.receipt.status, 'awaiting_funds');
    assert.deepEqual(routes(), ['POST /payouts/quote', 'POST /payouts/quote/submit']);
  });
});

describe('own.swaps.send', () => {
  const moveHandlers = (signing: SigningPayload) => ({
    'POST /moves/quote': ok(swapQuote()),
    [`GET /user/accounts/${SUB_ID}`]: [ok(subAccount()), ok(subAccount())],
    'GET /user/accounts?include=wallets': WALLETS,
    'POST /moves/quote/submit': ok(submission({ depositAddress: SMART_WALLET })),
    ...signingHandlers(signing),
    'GET /transactions/swq_1/status': ok({ quoteId: 'swq_1', status: 'confirmed' }),
  });

  it('moves money out of a sub account once the operation pays the main wallet from the sub account', async () => {
    const { calls, fetchImpl } = fakeApi(moveHandlers(prepared(operation({ from: SUB_WALLET, to: SMART_WALLET }), { recipient: SMART_WALLET })));
    const { receipt } = await hevn(fetchImpl).own.swaps.send({ from: SUB_ID, to: 'hevn', amount: 5 });
    assert.equal(receipt.status, 'confirmed');
    assert.deepEqual(calls.find((call) => call.path === '/signing/payload')!.body!.intent, { kind: 'swap', quoteId: 'swq_1' });
  });

  it('never signs a move that pays another address, leaves another wallet, converts or charges', async () => {
    await assert.rejects(
      hevn(fakeApi(moveHandlers(prepared(operation({ from: SUB_WALLET, to: RECIPIENT }), { recipient: SMART_WALLET }))).fetchImpl).own.swaps.send({
        from: SUB_ID,
        to: 'hevn',
        amount: 5,
      }),
      IntentRefused,
    );
    await assert.rejects(
      hevn(fakeApi(moveHandlers(prepared(operation({ from: SECOND_SUB_WALLET, to: SMART_WALLET }), { recipient: SMART_WALLET }))).fetchImpl).own.swaps.send({
        from: SUB_ID,
        to: 'hevn',
        amount: 5,
      }),
      (error: IntentRefused) => error.details.field === 'sender',
    );
    const charging = fakeApi({ 'POST /moves/quote': ok(swapQuote({ feeAmount: 0.1 })) });
    await assert.rejects(
      hevn(charging.fetchImpl).own.swaps.send({ from: SUB_ID, to: SECOND_SUB_ID, amount: 5 }),
      (error: IntentRefused) => error.code === 'account_mismatch',
    );
  });

  it('books a move once and funds the same quote again after a refused operation', async () => {
    const good = prepared(operation({ from: SUB_WALLET, to: SMART_WALLET }), { recipient: SMART_WALLET });
    const bad = prepared(operation({ from: SUB_WALLET, to: SMART_WALLET, amountAtomic: 6_000_000n }), { recipient: SMART_WALLET });
    const { routes, fetchImpl } = fakeApi({
      ...moveHandlers(good),
      [`GET /user/accounts/${SUB_ID}`]: [ok(subAccount()), ok(subAccount()), ok(subAccount()), ok(subAccount())],
      'POST /signing/payload': [ok(bad), ok(good)],
    });
    const input = { from: SUB_ID, to: 'hevn' as const, amount: 5 };
    const { swaps } = hevn(fetchImpl).own;
    const { quote, submission } = await swaps.book(input);
    await assert.rejects(swaps.fund(input, quote, submission, {}, { attempts: 1 }), (error: IntentRefused) => error.code === 'operation_mismatch');
    const { receipt } = await swaps.fund(input, quote, submission, {}, { attempts: 1 });
    assert.equal(receipt.status, 'confirmed');
    assert.deepEqual(
      routes().filter((route) => route.startsWith('POST /moves')),
      ['POST /moves/quote', 'POST /moves/quote/submit'],
    );
  });
});

describe('connect, clients and the other handles', () => {
  it('links a client, books its payout and opens the sign session with the bare quoteId', async () => {
    const { calls, fetchImpl } = fakeApi({
      'POST /connect/sessions': [ok({ url: 'https://sandbox.gethevn.com/connect?session=x', state: 's', expiresAt: '2026-12-12T10:10:00Z' })],
      'POST /partner/clients/link': ok({ id: 'cl_linked', status: 'ready' }),
      'POST /payouts/quote': ok(payoutQuote()),
      'POST /payouts/quote/submit': ok(submission()),
    });
    const client = hevn(fetchImpl);
    const linked = await client.connect.link('code-1', { idempotencyKey: 'link-1' });
    const handle = client.connect.client(linked.id);
    const { quote } = await handle.payouts.book({ contactId: CONTACT_ID, amount: 5 });
    await handle.payouts.signSession(quote.quoteId, 'https://partner.example/cb');
    assert.equal(calls[0]!.headers['idempotency-key'], 'link-1');
    assert.equal(calls[1]!.headers['x-hevn-account'], 'cl_linked');
    assert.equal(calls[3]!.headers['x-hevn-account'], undefined);
    assert.deepEqual(calls[3]!.body, { action: 'sign', payoutId: QUOTE_ID, redirectUri: 'https://partner.example/cb' });
  });

  it('walks partner clients by cursor and checks a wallet-funded payout of a client', async () => {
    const { calls, fetchImpl } = fakeApi({
      'GET /partner/clients?limit=1': ok({ items: [{ id: 'cl_a' }], nextCursor: 'c2' }),
      'GET /partner/clients?limit=1&cursor=c2': ok({ items: [{ id: 'cl_b' }], nextCursor: null }),
      'POST /payouts/quote': ok(payoutQuote({ fromAmount: 250 })),
      'POST /payouts/quote/submit': ok({ ...submission(), walletFunding: walletFunding() }),
    });
    const client = hevn(fetchImpl);
    const ids: string[] = [];
    for await (const item of client.clients.all({ limit: 1 })) ids.push(item.id);
    assert.deepEqual(ids, ['cl_a', 'cl_b']);
    const { funding } = await client.clients
      .client('cl_a')
      .payouts.fromWallet({ contactId: CONTACT_ID, amount: 250, sourceAccount: EXTERNAL_ID }, { transfer: { from: EXTERNAL_WALLET } });
    assert.equal(funding.amountAtomic, '250000000');
    assert.equal(calls.at(-1)!.headers['x-hevn-account'], 'cl_a');
  });

  it('sends every sandbox deposit with an Idempotency-Key, and routes the shared members to /api/v1', async () => {
    const { calls, fetchImpl } = fakeApi({
      'POST /sandbox/deposits': ok({ id: 'd1', status: 'completed' }),
      'POST /sandbox/crypto/deposits': ok({ id: 'd2', status: 'completed' }),
      'GET /user/accounts': ok({ accounts: [subAccount()], wallets: null }),
      'GET /banks': ok({ banks: [], allOptions: [], closedBanks: [] }),
      'GET /transactions?limit=50&offset=0&accountId=5b1c3e0a-9d44-4c1f-8e07-2f6a1d9b7c35': ok({ transactions: [], summary: null }),
      'POST /transfer_requests': () => ({ status: 202, body: { id: 'tr1', status: 'requested' } }),
      'GET /public/chains': ok({ tokens: [], chains: [] }),
      'POST /escrow': () => ({ status: 201, body: { id: 'esc_1', status: 'draft' } }),
    });
    const client = hevn(fetchImpl);
    await client.own.sandbox.deposit({ amount: '1', bankId: 'b1' });
    await client.own.sandbox.faucet({ amount: '1', accountId: SUB_ID }, { idempotencyKey: 'faucet-1' });
    assert.equal((await client.own.accounts.list())[0]!.id, SUB_ID);
    await client.own.banks.list();
    await client.own.transactions.list({ limit: 50, offset: 0, accountId: SUB_ID });
    await client.own.approvals.request({ quoteId: QUOTE_ID }, { idempotencyKey: 'tr-1' });
    await client.catalog.chains();
    await client.own.escrow.create({ receiver: 'cl_r', operator: 'cl_o', maxAmount: '1000000' });
    assert.deepEqual(calls[7]!.body, { receiver: 'cl_r', operator: 'cl_o', maxAmount: '1000000' });
    assert.match(calls[0]!.headers['idempotency-key']!, /^[0-9a-f-]{36}$/);
    assert.equal(calls[1]!.headers['idempotency-key'], 'faucet-1');
    assert.equal(calls[5]!.headers['idempotency-key'], 'tr-1');
  });

  it('refuses at compile time what only your own account can sign', () => {
    const { fetchImpl } = fakeApi({});
    const client = hevn(fetchImpl);
    const linked = client.connect.client('cl_1');
    const created = client.clients.client('cl_2');
    // @ts-expect-error a linked client's holder signs; there is no send
    void linked.payouts.send;
    // @ts-expect-error a client has no sub accounts
    void created.accounts.open;
    // @ts-expect-error only your own account swaps
    void created.swaps;
    // @ts-expect-error a client handle has no signing loop
    void linked.signing;
    assert.equal(typeof client.own.payouts.send, 'function');
  });
});
