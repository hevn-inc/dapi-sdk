import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { DeveloperKey, Hevn, HevnApiError, IntentRefused, OwnAccounts, PublicKeys, SignedPayouts, Swaps, type Fetch } from '../src/index.ts';

import {
  DIGEST,
  EXTERNAL_WALLET,
  NOW,
  RECIPIENT,
  SANDBOX,
  SECOND_SUB_WALLET,
  SMART_WALLET,
  SUB_WALLET,
  approval,
  debit,
  debitPayout,
  intentPayout,
  moveSwap,
  payload,
  signed,
  subAccount,
  walletPayout,
  walletTransfer,
} from './fixtures.ts';

interface Call {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: Record<string, unknown> | null;
}

type Handler = (call: Call) => { status: number; body?: unknown; headers?: Record<string, string> };

function fakeApi(handlers: Record<string, Handler | Handler[]>) {
  const calls: Call[] = [];
  const fetchImpl: Fetch = async (input, init) => {
    const url = new URL(String(input));
    const call: Call = {
      method: init?.method ?? 'GET',
      path: url.pathname.replace('/dapi/v1', '') + url.search,
      headers: Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>)),
      body: init?.body ? JSON.parse(String(init.body)) : null,
    };
    calls.push(call);
    const route = `${call.method} ${call.path}`;
    const handler = handlers[route];
    const next = Array.isArray(handler) ? handler.shift() : handler;
    if (!next) throw new Error(`unexpected ${route}`);
    const answer = next(call);
    return new Response(answer.body === undefined ? '' : JSON.stringify(answer.body), { status: answer.status, headers: answer.headers });
  };
  return { calls, fetchImpl };
}

const EMAIL = 'dev@example.com';

function refusedOver(code: string, field: string) {
  return (error: IntentRefused) => error.code === code && error.details.field === field;
}

function loginHandlers(): Record<string, Handler> {
  return {
    'POST /auth/challenge': ({ body }) => {
      const proof = Buffer.from(`hevn-developer-key-login:${body!.email}:${body!.nonce}:${body!.requestExpiry}`);
      if (!PublicKeys.verifies(String(body!.publicKey), String(body!.signature), proof))
        return { status: 401, body: { error: { code: 'invalid_credentials' } } };
      const expiry = Number(body!.requestExpiry);
      return {
        status: 200,
        body: {
          challengeId: 'c1',
          payload: payload({ message: `I am the owner of ${body!.email} ${body!.nonce}`, expiry, idempotencyKey: `developer-key-login:00ff:${body!.nonce}` }),
          expiresAt: new Date(expiry).toISOString(),
        },
      };
    },
    'POST /auth/token': () => ({
      status: 200,
      body: { accessToken: 'at-1', refreshToken: 'rt-1', expiresIn: 3600, userId: 'cl_self' },
    }),
  };
}

describe('Hevn', () => {
  const key = DeveloperKey.generate();

  it('logs in by verifying the challenge before signing it', async () => {
    const { calls, fetchImpl } = fakeApi({ ...loginHandlers(), 'GET /clients?limit=1': () => ({ status: 200, body: { items: [] } }) });
    const hevn = new Hevn({ key, email: EMAIL, environment: 'sandbox', fetch: fetchImpl, now: () => NOW });
    await hevn.clients.list({ limit: 1 });
    assert.deepEqual(
      calls.map((call) => `${call.method} ${call.path}`),
      ['POST /auth/challenge', 'POST /auth/token', 'GET /clients?limit=1'],
    );
    assert.equal(calls[2].headers.authorization, 'Bearer at-1');
    assert.equal(calls[2].headers['x-hevn-account'], undefined);
  });

  it('refuses to sign a challenge for another email', async () => {
    const { calls, fetchImpl } = fakeApi({
      'POST /auth/challenge': ({ body }) => ({
        status: 200,
        body: {
          challengeId: 'c1',
          payload: payload({
            message: `I am the owner of victim@example.com ${body!.nonce}`,
            expiry: Number(body!.requestExpiry),
            idempotencyKey: `developer-key-login:1:${body!.nonce}`,
          }),
          expiresAt: new Date(Number(body!.requestExpiry)).toISOString(),
        },
      }),
    });
    const hevn = new Hevn({ key, email: EMAIL, environment: 'sandbox', fetch: fetchImpl, now: () => NOW });
    await assert.rejects(hevn.login(), IntentRefused);
    assert.equal(calls.length, 1);
  });

  it('links a signed-in account and leaves its payouts to the holder to sign', async () => {
    const holderSigned = debitPayout({
      authorization: 'client',
      approval: null,
      debit: null,
    });
    const { calls, fetchImpl } = fakeApi({
      ...loginHandlers(),
      'POST /clients/link': ({ body }) => ({ status: 200, body: { id: 'cl_holder', code: body!.code } }),
      'POST /payouts': () => ({ status: 201, body: holderSigned }),
    });
    const hevn = new Hevn({ key, email: EMAIL, environment: 'sandbox', fetch: fetchImpl, now: () => NOW });

    const client = await hevn.connect.link<{ id: string; code: string }>('jwt-code');
    const payout = await hevn.connect.client(client.id).payouts.book({ contactId: 'ct_1', amount: '5.00' }, { idempotencyKey: 'pay-1' });

    assert.deepEqual(client, { id: 'cl_holder', code: 'jwt-code' });
    assert.equal(payout.authorization, 'client');
    assert.equal(payout.status, 'awaitingSignature');
    assert.deepEqual(
      calls.map((call) => `${call.method} ${call.path}`),
      ['POST /auth/challenge', 'POST /auth/token', 'POST /clients/link', 'POST /payouts'],
    );
    assert.equal(calls[2]!.headers['x-hevn-account'], undefined);
    assert.equal(calls[3]!.headers['x-hevn-account'], 'cl_holder');
    assert.deepEqual(calls[3]!.body, { contactId: 'ct_1', amount: '5.00' });
    assert.equal(calls[3]!.headers['idempotency-key'], 'pay-1');
  });

  it('refuses a booking for a linked client that answers anything but the holder’s signature', async () => {
    const { calls, fetchImpl } = fakeApi({
      ...loginHandlers(),
      'POST /payouts': [() => ({ status: 201, body: debitPayout() }), () => ({ status: 201, body: walletPayout() })],
    });
    const client = new Hevn({ key, email: EMAIL, environment: 'sandbox', fetch: fetchImpl, now: () => NOW }).connect.client('cl_holder');

    await assert.rejects(client.payouts.book({ contactId: 'ct_1', amount: '5.00' }, { idempotencyKey: 'pay-1' }), { code: 'authorization_kind' });
    await assert.rejects(client.payouts.book({ contactId: 'ct_1', amount: '5.00' }, { idempotencyKey: 'pay-2' }), { code: 'authorization_kind' });
    assert.equal(
      calls.some((call) => call.path.endsWith('/confirm')),
      false,
    );
  });

  it('creates a sign-in session for the browser window', async () => {
    const created = { url: 'https://sandbox.gethevn.com/connect?session=jwt', state: 'nonce-1', expiresAt: '2026-10-23T10:10:00Z' };
    const { calls, fetchImpl } = fakeApi({
      ...loginHandlers(),
      'POST /connect/sessions': () => ({ status: 201, body: created }),
    });
    const hevn = new Hevn({ key, email: EMAIL, environment: 'sandbox', fetch: fetchImpl, now: () => NOW });

    const issued = await hevn.connect.session({ action: 'sign', payoutId: 'po_1', redirectUri: 'https://partner.example/cb' });

    assert.deepEqual(issued, created);
    assert.deepEqual(calls[2].body, { action: 'sign', payoutId: 'po_1', redirectUri: 'https://partner.example/cb' });
    assert.equal(calls[2].headers['x-hevn-account'], undefined);
  });

  it('prepares, verifies, signs and confirms a payout until it settles', async () => {
    const prepared = debitPayout();
    const { calls, fetchImpl } = fakeApi({
      ...loginHandlers(),
      'GET /client': () => ({ status: 200, body: { id: 'cl_self', status: 'ready', baseSmartWallet: SMART_WALLET } }),
      'POST /payouts': () => ({ status: 201, body: prepared }),
      'POST /payouts/po_1/confirm': [
        () => ({ status: 202, body: { id: 'po_1', status: 'submitted' } }),
        ({ body }) => {
          const bytes = Buffer.from(prepared.approval!.payload, 'base64');
          const ok = PublicKeys.verifies(String(body!.publicKey), String(body!.signature), bytes);
          return ok
            ? { status: 200, body: { id: 'po_1', status: 'settled', transactionHash: '0xfeed' } }
            : { status: 400, body: { error: { code: 'signature_invalid' } } };
        },
      ],
    });
    const hevn = new Hevn({ key, email: EMAIL, environment: 'sandbox', fetch: fetchImpl, now: () => NOW });
    const { receipt } = await hevn.own.payouts.send(
      { contactId: 'ct_1', amount: '5.00' },
      { debit: { token: 'USDC', amount: '5', address: RECIPIENT } },
      { idempotencyKey: 'pay-1' },
    );

    assert.equal(receipt.status, 'settled');
    assert.equal(receipt.transactionHash, '0xfeed');
    const open = calls.find((call) => call.path === '/payouts')!;
    assert.equal(open.headers['idempotency-key'], 'pay-1');
    assert.equal(open.headers['x-hevn-account'], 'cl_self');
    assert.deepEqual(open.body, { contactId: 'ct_1', amount: '5.00', publicKey: key.publicKey });
  });

  it('never confirms a payout whose debit pays someone else', async () => {
    const hijacked = debitPayout({ debit: { ...debitPayout().debit!, address: '0x2222222222222222222222222222222222222222' } });
    const { calls, fetchImpl } = fakeApi({
      ...loginHandlers(),
      'GET /client': () => ({ status: 200, body: { id: 'cl_self', status: 'ready', baseSmartWallet: SMART_WALLET } }),
      'POST /payouts': () => ({ status: 201, body: hijacked }),
    });
    const hevn = new Hevn({ key, email: EMAIL, environment: SANDBOX, fetch: fetchImpl, now: () => NOW });
    const sending = hevn.own.payouts.send({ contactId: 'ct_1', amount: '5' }, { debit: { token: 'USDC', amount: '5', address: RECIPIENT } });
    await assert.rejects(sending, { code: 'debit_mismatch' });
    assert.equal(
      calls.some((call) => call.path.endsWith('/confirm')),
      false,
    );
  });

  it('re-opens with the same idempotency key when the approval expired unsigned', async () => {
    const { calls, fetchImpl } = fakeApi({
      ...loginHandlers(),
      'GET /client': () => ({ status: 200, body: { id: 'cl_self', status: 'ready', baseSmartWallet: SMART_WALLET } }),
      'POST /payouts': [
        () => ({ status: 201, body: debitPayout() }),
        () => ({ status: 200, body: debitPayout({ approval: approval({ expiry: NOW + 100_000 }) }) }),
      ],
      'POST /payouts/po_1/confirm': [
        () => ({ status: 409, body: { error: { code: 'funding_attempt_expired' } } }),
        () => ({ status: 409, body: { error: { code: 'already_funded', details: { transactionHash: '0xdone' } } } }),
      ],
    });
    const hevn = new Hevn({ key, email: EMAIL, environment: 'sandbox', fetch: fetchImpl, now: () => NOW });
    const { receipt } = await hevn.own.payouts.send({ contactId: 'ct_1', amount: '5' }, { debit: { token: 'USDC', amount: '5' } }, { idempotencyKey: 'pay-2' });
    assert.equal(receipt.status, 'settled');
    assert.equal(receipt.transactionHash, '0xdone');
    const opens = calls.filter((call) => call.path === '/payouts');
    assert.deepEqual(
      opens.map((call) => call.headers['idempotency-key']),
      ['pay-2', 'pay-2'],
    );
  });

  it('registers, lists, reads and archives external accounts of an external-wallet client', async () => {
    const account = subAccount({ accountId: 'acc_1', kind: 'external', address: EXTERNAL_WALLET, label: 'Treasury', balance: '12.5' });
    const { calls, fetchImpl } = fakeApi({
      ...loginHandlers(),
      'POST /client/accounts': () => ({ status: 201, body: account }),
      'GET /client/accounts?limit=10': () => ({ status: 200, body: { items: [account], nextCursor: 'c2' } }),
      'GET /client/accounts/acc_1': () => ({ status: 200, body: account }),
      'DELETE /client/accounts/acc_1': () => ({ status: 200, body: account }),
    });
    const client = new Hevn({ key, email: EMAIL, environment: 'sandbox', fetch: fetchImpl, now: () => NOW }).externalWallets.client('cl_7YQ2Kf3mN8');

    const created = await client.accounts.register({ chain: 'base', address: EXTERNAL_WALLET, label: 'Treasury' }, { idempotencyKey: 'acc-key-1' });
    const page = await client.accounts.list({ limit: 10 });
    const read = await client.accounts.get(created.accountId);
    const archived = await client.accounts.archive(created.accountId, { idempotencyKey: 'acc-key-2' });

    assert.deepEqual([created, read, archived], [account, account, account]);
    assert.deepEqual(page, { items: [account], nextCursor: 'c2' });
    const [create, , , remove] = calls.slice(2);
    assert.deepEqual(create!.body, { chain: 'base', address: EXTERNAL_WALLET, label: 'Treasury' });
    assert.equal(create!.headers['idempotency-key'], 'acc-key-1');
    assert.equal(remove!.body, null);
    assert.equal(remove!.headers['idempotency-key'], 'acc-key-2');
    assert.ok(calls.slice(2).every((call) => call.headers['x-hevn-account'] === 'cl_7YQ2Kf3mN8'));
  });

  it('opens a sub account on the integrator account by label, and reads it back as a sub account', async () => {
    const { calls, fetchImpl } = fakeApi({
      ...loginHandlers(),
      'POST /client/accounts': [
        () => ({ status: 201, body: subAccount() }),
        () => ({ status: 200, body: subAccount(), headers: { 'idempotency-replayed': 'true' } }),
        () => ({ status: 201, body: subAccount({ accountId: 'acc_sub2', label: 'Investor 1043' }) }),
      ],
      'GET /client/accounts/acc_sub1': () => ({ status: 200, body: subAccount() }),
      'GET /client/accounts/acc_1': () => ({ status: 200, body: subAccount({ accountId: 'acc_1', kind: 'external', address: EXTERNAL_WALLET }) }),
      'DELETE /client/accounts/acc_sub1': () => ({ status: 409, body: { error: { code: 'account_archive_unsupported' } } }),
      'GET /client/balance': () => ({
        status: 200,
        body: {
          clientId: 'cl_self',
          baseSmartWallet: SMART_WALLET,
          accounts: [
            { account: 'USDC', balance: '4.00', usdValue: '4.00' },
            { account: 'USDC', balance: '25.00', usdValue: '25.00', accountId: 'acc_sub1' },
          ],
          totalUsd: '29.00',
        },
      }),
    });
    const { own } = new Hevn({ key, email: EMAIL, environment: 'sandbox', fetch: fetchImpl, now: () => NOW });

    const created = await own.accounts.open({ label: 'Investor 1042' });
    const again = await own.accounts.open({ label: 'Investor 1042' });
    const inRd = await own.accounts.open({ label: 'Investor 1043', asset: 'RD' });
    const sub = await own.accounts.sub(created.accountId);
    const balance = await own.balance();

    assert.deepEqual([created.kind, again.accountId, inRd.accountId], ['sub', 'acc_sub1', 'acc_sub2']);
    assert.equal(sub.address, SUB_WALLET);
    assert.deepEqual(
      calls.slice(2, 5).map((call) => call.body),
      [
        { kind: 'sub', label: 'Investor 1042' },
        { kind: 'sub', label: 'Investor 1042' },
        { kind: 'sub', label: 'Investor 1043', asset: 'RD' },
      ],
    );
    assert.equal(balance.accounts.find((row) => row.accountId === 'acc_sub1')!.balance, '25.00');
    await assert.rejects(own.accounts.sub('acc_1'), { code: 'account_mismatch' });
    await assert.rejects(own.accounts.archive('acc_sub1'), { status: 409, code: 'account_archive_unsupported' });
    assert.ok(calls.slice(2).every((call) => call.headers['x-hevn-account'] === 'cl_self'));
  });

  it('offers no sub account on a client, and surfaces the refusal of a raw request for one', async () => {
    const { calls, fetchImpl } = fakeApi({
      ...loginHandlers(),
      'POST /client/accounts': () => ({
        status: 403,
        body: {
          error: { code: 'account_not_controlled', message: 'A sub account is opened on your own account only', details: { clientId: 'cl_7YQ2Kf3mN8' } },
        },
      }),
    });
    const hevn = new Hevn({ key, email: EMAIL, environment: 'sandbox', fetch: fetchImpl, now: () => NOW });
    const linked = hevn.connect.client('cl_7YQ2Kf3mN8');
    const external = hevn.externalWallets.client('cl_7YQ2Kf3mN8');

    assert.equal('open' in linked.accounts, false);
    assert.equal('open' in external.accounts, false);
    await assert.rejects(
      external.post('/client/accounts', { kind: 'sub', label: 'Investor 1042' }),
      (error: unknown) =>
        error instanceof HevnApiError && error.status === 403 && error.code === 'account_not_controlled' && error.details.clientId === 'cl_7YQ2Kf3mN8',
    );
    assert.equal(calls[2]!.headers['x-hevn-account'], 'cl_7YQ2Kf3mN8');
  });

  it('co-signs a payout from a sub account as a debit and never as the wallet intent or a wallet transfer', async () => {
    const { calls, fetchImpl } = fakeApi({
      ...loginHandlers(),
      'GET /client/accounts/acc_sub1': () => ({ status: 200, body: subAccount() }),
      'POST /payouts': [
        () => ({ status: 201, body: debitPayout(signed(debit({ from: SUB_WALLET }))) }),
        () => ({ status: 201, body: intentPayout() }),
        () => ({ status: 201, body: walletPayout() }),
      ],
      'POST /payouts/po_1/confirm': () => ({ status: 200, body: { id: 'po_1', status: 'settled', transactionHash: '0xfeed' } }),
    });
    const { own } = new Hevn({ key, email: EMAIL, environment: 'sandbox', fetch: fetchImpl, now: () => NOW });
    const input = { contactId: 'ct_1', amount: '5.00', sourceAccount: 'acc_sub1' } as const;
    const expected = { token: 'USDC', amount: '5', address: RECIPIENT } as const;

    const { receipt } = await own.payouts.send(input, { debit: expected }, { idempotencyKey: 'pay-s1' });
    await assert.rejects(own.payouts.send(input, { debit: expected, intent: { smartWallet: SMART_WALLET }, allow: ['debit', 'intent'] }), {
      code: 'authorization_kind',
    });
    await assert.rejects(own.payouts.send(input, { debit: expected }), { code: 'authorization_kind' });

    assert.equal(receipt.status, 'settled');
    const opens = calls.filter((call) => call.path === '/payouts');
    assert.deepEqual(opens[0]!.body, { contactId: 'ct_1', amount: '5.00', sourceAccount: 'acc_sub1', publicKey: key.publicKey });
    assert.equal(calls.filter((call) => call.path.endsWith('/confirm')).length, 1);
    assert.equal(calls.filter((call) => call.path === '/client/accounts/acc_sub1').length, 1);
  });

  it('never signs a payout from a sub account whose operation spends another wallet', async () => {
    const fromMain = debitPayout();
    const mislabelled = debitPayout(signed({ ...debit(), sourceAddress: SUB_WALLET }));
    const { calls, fetchImpl } = fakeApi({
      ...loginHandlers(),
      'GET /client/accounts/acc_sub1': () => ({ status: 200, body: subAccount() }),
      'GET /client': () => ({ status: 200, body: { id: 'cl_self', status: 'ready', baseSmartWallet: SMART_WALLET } }),
      'POST /payouts': [
        () => ({ status: 201, body: fromMain }),
        () => ({ status: 201, body: mislabelled }),
        () => ({ status: 201, body: debitPayout(signed(debit({ from: SUB_WALLET }))) }),
        () => ({ status: 201, body: debitPayout({ debit: { ...debit(), operation: undefined as never } }) }),
      ],
    });
    const { own } = new Hevn({ key, email: EMAIL, environment: 'sandbox', fetch: fetchImpl, now: () => NOW });
    const expected = { token: 'USDC', amount: '5', address: RECIPIENT } as const;
    const fromSub = { contactId: 'ct_1', amount: '5.00', sourceAccount: 'acc_sub1' } as const;

    await assert.rejects(own.payouts.send(fromSub, { debit: expected }), refusedOver('debit_mismatch', 'sourceAddress'));
    await assert.rejects(own.payouts.send(fromSub, { debit: expected }), refusedOver('operation_mismatch', 'sender'));
    await assert.rejects(own.payouts.send({ contactId: 'ct_1', amount: '5.00' }, { debit: expected }), { code: 'debit_mismatch' });
    await assert.rejects(own.payouts.send({ contactId: 'ct_1', amount: '5.00' }, { debit: expected }), { code: 'operation_mismatch' });

    assert.equal(
      calls.some((call) => call.path.endsWith('/confirm')),
      false,
    );
  });

  it('moves money out of a sub account once the debit pays the wallet of the destination', async () => {
    const { calls, fetchImpl } = fakeApi({
      ...loginHandlers(),
      'GET /client/accounts/acc_sub1': () => ({ status: 200, body: subAccount() }),
      'GET /client/accounts/acc_sub2': () => ({ status: 200, body: subAccount({ accountId: 'acc_sub2', address: SECOND_SUB_WALLET }) }),
      'GET /client': () => ({ status: 200, body: { id: 'cl_self', status: 'ready', baseSmartWallet: SMART_WALLET } }),
      'POST /swaps': [
        () => ({ status: 201, body: moveSwap() }),
        () => ({ status: 201, body: moveSwap({ id: 'sw_2', destinationAccount: 'acc_sub2', ...signed(debit({ from: SUB_WALLET, to: SECOND_SUB_WALLET })) }) }),
      ],
      'POST /swaps/sw_1/confirm': () => ({ status: 200, body: { id: 'sw_1', status: 'settled', transactionHash: '0xfeed' } }),
      'POST /swaps/sw_2/confirm': () => ({ status: 200, body: { id: 'sw_2', status: 'settled', transactionHash: '0xbeef' } }),
    });
    const { own } = new Hevn({ key, email: EMAIL, environment: 'sandbox', fetch: fetchImpl, now: () => NOW });
    const expected = { token: 'USDC', amount: '5' };

    const toMain = await own.swaps.send(
      { sourceAccount: 'acc_sub1', destinationAccount: 'USDC', amount: '5.00' },
      { debit: expected },
      { idempotencyKey: 'mv-1' },
    );
    const toSub = await own.swaps.send(
      { sourceAccount: 'acc_sub1', destinationAccount: 'acc_sub2', amount: '5.00' },
      { debit: expected },
      { idempotencyKey: 'mv-2' },
    );

    assert.deepEqual([toMain.receipt.status, toSub.receipt.transactionHash], ['settled', '0xbeef']);
    assert.deepEqual(
      calls.slice(2, 6).map((call) => `${call.method} ${call.path}`),
      ['GET /client/accounts/acc_sub1', 'GET /client', 'POST /swaps', 'POST /swaps/sw_1/confirm'],
    );
    assert.deepEqual(calls[4]!.body, { sourceAccount: 'acc_sub1', destinationAccount: 'USDC', amount: '5.00', publicKey: key.publicKey });
  });

  it('reads a submitted swap at its pollUrl until it settles, reading again after a failed or early read and never confirming twice', async () => {
    const { calls, fetchImpl } = fakeApi({
      ...loginHandlers(),
      'GET /client/accounts/acc_sub1': () => ({ status: 200, body: subAccount() }),
      'GET /client': () => ({ status: 200, body: { id: 'cl_self', status: 'ready', baseSmartWallet: SMART_WALLET } }),
      'POST /swaps': () => ({ status: 201, body: moveSwap() }),
      'POST /swaps/sw_1/confirm': [
        () => ({ status: 200, body: { id: 'sw_1', status: 'submitted', transactionHash: '0xfeed', pollUrl: `${SANDBOX.apiUrl}/swaps/sw_1` } }),
      ],
      'GET /swaps/sw_1': [
        () => ({ status: 502, body: { error: { code: 'internal_error' } } }),
        () => ({ status: 200, body: { id: 'sw_1', status: 'awaitingSignature' } }),
        () => ({ status: 200, body: { id: 'sw_1', status: 'settled', transactionHash: '0xfeed' } }),
      ],
    });
    const { own } = new Hevn({ key, email: EMAIL, environment: 'sandbox', fetch: fetchImpl, now: () => NOW });

    const { receipt } = await own.swaps.send(
      { sourceAccount: 'acc_sub1', destinationAccount: 'USDC', amount: '5.00' },
      { debit: { token: 'USDC', amount: '5' } },
    );

    assert.deepEqual([receipt.status, receipt.transactionHash], ['settled', '0xfeed']);
    assert.equal(calls.filter((call) => call.path.endsWith('/confirm')).length, 1);
    assert.equal(calls.filter((call) => call.path === '/swaps/sw_1').length, 3);
  });

  it('answers a swap that is still settling at the deadline as submitted instead of failing', async () => {
    const { calls, fetchImpl } = fakeApi({
      ...loginHandlers(),
      'GET /client/accounts/acc_sub1': () => ({ status: 200, body: subAccount() }),
      'GET /client': () => ({ status: 200, body: { id: 'cl_self', status: 'ready', baseSmartWallet: SMART_WALLET } }),
      'POST /swaps': () => ({ status: 201, body: moveSwap() }),
      'POST /swaps/sw_1/confirm': [() => ({ status: 200, body: { id: 'sw_1', status: 'submitted', pollUrl: `${SANDBOX.apiUrl}/swaps/sw_1` } })],
      'GET /swaps/sw_1': () => ({ status: 200, body: { id: 'sw_1', status: 'submitted' } }),
    });
    const { own } = new Hevn({ key, email: EMAIL, environment: 'sandbox', fetch: fetchImpl, now: () => NOW });

    const { receipt } = await own.swaps.send(
      { sourceAccount: 'acc_sub1', destinationAccount: 'USDC', amount: '5.00' },
      { debit: { token: 'USDC', amount: '5' } },
      { deadlineMs: -1 },
    );

    assert.deepEqual([receipt.id, receipt.status], ['sw_1', 'submitted']);
    assert.equal(calls.filter((call) => call.path.endsWith('/confirm')).length, 1);
  });

  it('does not confirm a replayed swap that was already funded and carries no approval', async () => {
    const { calls, fetchImpl } = fakeApi({
      ...loginHandlers(),
      'GET /client/accounts/acc_sub1': () => ({ status: 200, body: subAccount() }),
      'GET /client': () => ({ status: 200, body: { id: 'cl_self', status: 'ready', baseSmartWallet: SMART_WALLET } }),
      'POST /swaps': () => ({ status: 200, body: moveSwap({ status: 'submitted', authorization: undefined, approval: null, debit: null }) }),
    });
    const { own } = new Hevn({ key, email: EMAIL, environment: 'sandbox', fetch: fetchImpl, now: () => NOW });

    const { prepared, receipt } = await own.swaps.send(
      { sourceAccount: 'acc_sub1', destinationAccount: 'USDC', amount: '5.00' },
      { debit: { token: 'USDC', amount: '5' } },
      { idempotencyKey: 'mv-1' },
    );

    assert.deepEqual([prepared.authorization, prepared.approval, receipt.id, receipt.status], [undefined, null, 'sw_1', 'submitted']);
    assert.equal(
      calls.some((call) => call.path.endsWith('/confirm')),
      false,
    );
  });

  it('lists the virtual accounts opened on one account', async () => {
    const { calls, fetchImpl } = fakeApi({
      ...loginHandlers(),
      'GET /banks?accountId=acc_sub1': () => ({ status: 200, body: { rails: [{ product: 'us', opened: true, accountId: 'acc_sub1', blockers: [] }] } }),
      'GET /banks': () => ({ status: 200, body: { rails: [] } }),
    });
    const { own } = new Hevn({ key, email: EMAIL, environment: 'sandbox', fetch: fetchImpl, now: () => NOW });

    const scoped = await own.banks.list({ accountId: 'acc_sub1' });
    await own.banks.list();

    assert.equal(scoped.rails[0]!.accountId, 'acc_sub1');
    assert.deepEqual(
      calls.slice(-2).map((call) => call.path),
      ['/banks?accountId=acc_sub1', '/banks'],
    );
  });

  it('never signs a move that pays another address, leaves another account, or is not a debit', async () => {
    const elsewhere = { ...moveSwap().debit!, address: RECIPIENT };
    const signedAsIntent = moveSwap({ authorization: 'intent', debit: null, intent: { digest: DIGEST, settles: 'message_signature' } });
    const { calls, fetchImpl } = fakeApi({
      ...loginHandlers(),
      'GET /client/accounts/acc_sub1': () => ({ status: 200, body: subAccount() }),
      'GET /client/accounts/acc_1': () => ({ status: 200, body: subAccount({ accountId: 'acc_1', kind: 'external', address: EXTERNAL_WALLET }) }),
      'GET /client/accounts/acc_twin': () => ({ status: 200, body: subAccount({ accountId: 'acc_twin' }) }),
      'GET /client': () => ({ status: 200, body: { id: 'cl_self', status: 'ready', baseSmartWallet: SMART_WALLET } }),
      'POST /swaps': [
        () => ({ status: 201, body: moveSwap({ debit: elsewhere }) }),
        () => ({ status: 201, body: moveSwap({ sourceAccount: 'USDC' }) }),
        () => ({ status: 201, body: signedAsIntent }),
        () => ({ status: 201, body: moveSwap(signed(debit({ to: SMART_WALLET }))) }),
      ],
    });
    const { own } = new Hevn({ key, email: EMAIL, environment: 'sandbox', fetch: fetchImpl, now: () => NOW });
    const out = { sourceAccount: 'acc_sub1', destinationAccount: 'USDC', amount: '5.00' } as const;
    const expected = { token: 'USDC', amount: '5' };

    await assert.rejects(own.swaps.send(out, { debit: expected }), { code: 'debit_mismatch' });
    await assert.rejects(own.swaps.send(out, { debit: expected }), { code: 'account_mismatch' });
    await assert.rejects(own.swaps.send(out, { debit: expected, intent: { smartWallet: SMART_WALLET } }), { code: 'authorization_kind' });
    await assert.rejects(own.swaps.send(out, { debit: { ...expected, address: RECIPIENT } }), { code: 'account_mismatch' });
    await assert.rejects(own.swaps.send(out, { debit: expected }), refusedOver('debit_mismatch', 'sourceAddress'));
    await assert.rejects(own.swaps.send(out, { debit: { ...expected, from: SMART_WALLET } }), { code: 'account_mismatch' });
    await assert.rejects(own.swaps.send(out, {}), { code: 'authorization_kind' });
    await assert.rejects(own.swaps.send({ ...out, sourceAccount: 'acc_1' }, { debit: expected }), { code: 'account_mismatch' });
    await assert.rejects(own.swaps.send({ ...out, destinationAccount: 'acc_twin' }, { debit: expected }), { code: 'account_mismatch' });

    assert.equal(calls.filter((call) => call.path === '/swaps').length, 4);
    assert.equal(
      calls.some((call) => call.path.endsWith('/confirm')),
      false,
    );
  });

  it('returns the transfer of a wallet-funded payout without signing or confirming anything', async () => {
    const { calls, fetchImpl } = fakeApi({ ...loginHandlers(), 'POST /payouts': () => ({ status: 201, body: walletPayout() }) });
    const client = new Hevn({ key, email: EMAIL, environment: 'sandbox', fetch: fetchImpl, now: () => NOW }).externalWallets.client('cl_7YQ2Kf3mN8');

    const { payout, transfer } = await client.payouts.book(
      { contactId: 'ct_1', amount: '5.00', sourceAccount: 'acc_1' },
      { transfer: { from: EXTERNAL_WALLET, amount: '5' }, quote: { fromAmount: '5' } },
      { idempotencyKey: 'pay-w1' },
    );

    assert.equal(payout.authorization, 'wallet');
    assert.equal(payout.status, 'awaitingSignature');
    assert.deepEqual(transfer, walletTransfer());
    assert.deepEqual(
      calls.map((call) => `${call.method} ${call.path}`),
      ['POST /auth/challenge', 'POST /auth/token', 'POST /payouts'],
    );
    assert.deepEqual(calls[2]!.body, { contactId: 'ct_1', amount: '5.00', sourceAccount: 'acc_1' });
    assert.equal(calls[2]!.headers['x-hevn-account'], 'cl_7YQ2Kf3mN8');
  });

  it('refuses a wallet transfer from another address, a booking that is not wallet-funded, and a transfer nobody expected', async () => {
    const hijacked = walletPayout({ transfer: walletTransfer({ fromAddress: '0x2222222222222222222222222222222222222222' }) });
    const { calls, fetchImpl } = fakeApi({
      ...loginHandlers(),
      'POST /payouts': [() => ({ status: 201, body: hijacked }), () => ({ status: 201, body: debitPayout() }), () => ({ status: 201, body: walletPayout() })],
    });
    const hevn = new Hevn({ key, email: EMAIL, environment: 'sandbox', fetch: fetchImpl, now: () => NOW });
    const client = hevn.externalWallets.client('cl_7YQ2Kf3mN8');

    const input = { contactId: 'ct_1', amount: '5', sourceAccount: 'acc_1' } as const;
    const expected = { transfer: { from: EXTERNAL_WALLET, amount: '5' } } as const;
    await assert.rejects(client.payouts.book(input, expected, { idempotencyKey: 'pay-w2' }), { code: 'transfer_mismatch' });
    await assert.rejects(client.payouts.book(input, expected, { idempotencyKey: 'pay-w3' }), { code: 'authorization_kind' });
    await assert.rejects(hevn.own.payouts.send(input, { debit: { token: 'USDC', amount: '5', address: RECIPIENT } }), { code: 'authorization_kind' });
    assert.equal(
      calls.some((call) => call.path.endsWith('/confirm')),
      false,
    );
  });

  it('answers a replayed wallet-funded payout that already moved as it stands', async () => {
    const funded = walletPayout({ status: 'submitted', transfer: null });
    const { fetchImpl } = fakeApi({ ...loginHandlers(), 'POST /payouts': () => ({ status: 200, body: funded }) });
    const hevn = new Hevn({ key, email: EMAIL, environment: 'sandbox', fetch: fetchImpl, now: () => NOW });

    const booked = await hevn.externalWallets
      .client('cl_7YQ2Kf3mN8')
      .payouts.book({ contactId: 'ct_1', amount: '5', sourceAccount: 'acc_1' }, { transfer: { from: EXTERNAL_WALLET } }, { idempotencyKey: 'pay-w1' });
    const own = await hevn.own.payouts.send({ contactId: 'ct_1', amount: '5', sourceAccount: 'acc_1' }, { transfer: { from: EXTERNAL_WALLET } });

    assert.equal(booked.payout.status, 'submitted');
    assert.equal(booked.transfer, undefined);
    assert.deepEqual(own.receipt, { id: 'po_1', status: 'submitted' });
    assert.equal(own.transfer, undefined);
  });

  it('never treats a payout of the integrator account as one a holder signs', async () => {
    const holderSigned = debitPayout({ authorization: 'client', approval: null, debit: null });
    const { calls, fetchImpl } = fakeApi({ ...loginHandlers(), 'POST /payouts': () => ({ status: 201, body: holderSigned }) });
    const { own } = new Hevn({ key, email: EMAIL, environment: 'sandbox', fetch: fetchImpl, now: () => NOW });

    await assert.rejects(own.payouts.send({ contactId: 'ct_1', amount: '5' }, { debit: { token: 'USDC', amount: '5', address: RECIPIENT } }), {
      code: 'authorization_kind',
    });
    assert.equal(
      calls.some((call) => call.path.endsWith('/confirm')),
      false,
    );
  });

  it('addresses receiving accounts by product, payins and the ledger by external account', async () => {
    const { calls, fetchImpl } = fakeApi({
      ...loginHandlers(),
      'POST /banks': () => ({ status: 201, body: { product: 'us', accountId: 'acc_1', blockers: [] } }),
      'GET /banks/us?accountId=acc_1': () => ({ status: 200, body: { product: 'us', accountId: 'acc_1', blockers: [] } }),
      'GET /banks/us/rate': () => ({ status: 200, body: { currency: 'USD', rate: '1' } }),
      'POST /payins': () => ({ status: 201, body: { id: 'pi_1', status: 'pending', accountId: 'acc_1' } }),
      'GET /transactions?accountId=acc_1&limit=5': () => ({ status: 200, body: { items: [{ id: 'txn_1', accountId: 'acc_1' }] } }),
      'GET /contacts/ct_1/capabilities?amount=5.00': () => ({ status: 200, body: { available: true } }),
    });
    const client = new Hevn({ key, email: EMAIL, environment: 'sandbox', fetch: fetchImpl, now: () => NOW }).externalWallets.client('cl_7YQ2Kf3mN8');

    const opened = await client.banks.open({ product: 'us', accountId: 'acc_1' }, { idempotencyKey: 'bank-1' });
    const read = await client.banks.get('us', { accountId: 'acc_1' });
    const rate = await client.banks.rate('us');
    const payin = await client.payins.create({
      amount: '5.00',
      currency: 'USDC',
      originChainId: 'arb',
      destinationAccount: 'acc_1',
      refundAddress: RECIPIENT,
    });
    const rows = await client.transactions.list({ accountId: 'acc_1', limit: 5 });
    await client.contacts.capabilities('ct_1', { amount: '5.00' });

    assert.equal(opened.accountId, 'acc_1');
    assert.equal(read.accountId, 'acc_1');
    assert.equal(rate.rate, '1');
    assert.equal(payin.accountId, 'acc_1');
    assert.equal(rows.items[0]!.accountId, 'acc_1');
    assert.deepEqual(calls[2]!.body, { product: 'us', accountId: 'acc_1' });
    assert.deepEqual(calls[5]!.body, {
      amount: '5.00',
      currency: 'USDC',
      originChainId: 'arb',
      destinationAccount: 'acc_1',
      refundAddress: RECIPIENT,
    });
  });

  it('creates a client and reads the catalog without acting for anyone', async () => {
    const { calls, fetchImpl } = fakeApi({
      ...loginHandlers(),
      'POST /clients': ({ body }) => ({ status: 202, body: { id: 'cl_new', status: 'provisioning', name: body!.name } }),
      'GET /chains': () => ({ status: 200, body: { chains: [] } }),
      'GET /rates?from=EUR&to=USDC': () => ({ status: 200, body: { fromCurrency: 'EUR', toCurrency: 'USDC', rate: '1.08', indicative: true } }),
    });
    const hevn = new Hevn({ key, email: EMAIL, environment: 'sandbox', fetch: fetchImpl, now: () => NOW });

    const created = await hevn.externalWallets.create({ name: 'Northwind LLC', email: 'ops@northwind.example' }, { idempotencyKey: 'client-1' });
    const { chains } = await hevn.catalog.chains();
    const rate = await hevn.catalog.rate('EUR', 'USDC');

    assert.equal(created.status, 'provisioning');
    assert.deepEqual(chains, []);
    assert.equal(rate.rate, '1.08');
    assert.deepEqual(calls[2]!.body, { name: 'Northwind LLC', email: 'ops@northwind.example' });
    assert.equal(calls[2]!.headers['idempotency-key'], 'client-1');
    assert.equal(calls[2]!.headers['x-hevn-account'], undefined);
  });

  it('re-mints the session once on 401 and surfaces API errors with their code', async () => {
    const { fetchImpl } = fakeApi({
      ...loginHandlers(),
      'POST /auth/refresh': () => ({ status: 200, body: { accessToken: 'at-2', expiresIn: 3600, userId: 'cl_self' } }),
      'GET /contacts/ct_9': [
        () => ({ status: 401, body: { error: { code: 'unauthenticated' } } }),
        ({ headers }) =>
          headers.authorization === 'Bearer at-2'
            ? { status: 404, body: { error: { code: 'not_found', message: 'No such contact' } } }
            : { status: 500, body: {} },
      ],
    });
    const hevn = new Hevn({ key, email: EMAIL, environment: 'sandbox', fetch: fetchImpl, now: () => NOW });
    await assert.rejects(
      hevn.own.contacts.get('ct_9'),
      (error: unknown) => error instanceof HevnApiError && error.status === 404 && error.code === 'not_found',
    );
  });
});

describe('the three entry points', () => {
  const key = DeveloperKey.generate();

  it('addresses the integrator account by the session’s own id, without the caller naming it', async () => {
    const { calls, fetchImpl } = fakeApi({
      'POST /auth/refresh': () => ({ status: 200, body: { accessToken: 'at-2', expiresIn: 3600, userId: 'cl_self' } }),
      'GET /client/accounts?limit=5': () => ({ status: 200, body: { items: [] } }),
      'GET /client/balance': () => ({ status: 200, body: { clientId: 'cl_self', accounts: [], totalUsd: '0' } }),
      'GET /clients?limit=1': () => ({ status: 200, body: { items: [] } }),
    });
    const hevn = new Hevn({ key, email: EMAIL, environment: 'sandbox', fetch: fetchImpl, now: () => NOW, refreshToken: 'rt-0' });

    await hevn.own.accounts.list({ limit: 5 });
    await hevn.own.balance();
    await hevn.clients.list({ limit: 1 });

    assert.equal(await hevn.own.id(), 'cl_self');
    assert.deepEqual(
      calls.map((call) => `${call.method} ${call.path} ${call.headers['x-hevn-account'] ?? '-'}`),
      ['POST /auth/refresh -', 'GET /client/accounts?limit=5 cl_self', 'GET /client/balance cl_self', 'GET /clients?limit=1 -'],
    );
  });

  it('names a client in X-Hevn-Account on its handle and refuses an id that is not a client', async () => {
    const { calls, fetchImpl } = fakeApi({
      ...loginHandlers(),
      'GET /client': () => ({ status: 200, body: { id: 'cl_a', status: 'ready' } }),
      'GET /client/kyb': () => ({ status: 200, body: { status: 'notStarted' } }),
      'POST /swaps/preview': () => ({ status: 200, body: { sourceAccount: 'USDC', destinationAccount: 'EURC', quote: {} } }),
    });
    const hevn = new Hevn({ key, email: EMAIL, environment: 'sandbox', fetch: fetchImpl, now: () => NOW });

    await hevn.connect.client('cl_a').profile();
    await hevn.externalWallets.client('cl_b').kyb.read();
    await hevn.connect.client('cl_a').swaps.preview({ sourceAccount: 'USDC', destinationAccount: 'EURC', amount: '1' });

    assert.deepEqual(
      calls.slice(2).map((call) => call.headers['x-hevn-account']),
      ['cl_a', 'cl_b', 'cl_a'],
    );
    assert.throws(() => hevn.connect.client('acc_1'), TypeError);
    assert.throws(() => hevn.externalWallets.client('northwind'), TypeError);
    assert.equal(Hevn.accountId('acc_9f2c'), 'acc_9f2c');
    assert.throws(() => Hevn.accountId('cl_1'), TypeError);
  });

  it('sends the faucet to a sub account, a bank deposit to a virtual account, and moves a payout as the bank would', async () => {
    const { calls, fetchImpl } = fakeApi({
      ...loginHandlers(),
      'POST /sandbox/deposits': [
        () => ({ status: 202, body: { depositId: 'sbx_cd_1', status: 'submitted', accountId: 'acc_sub1' } }),
        () => ({ status: 200, body: { depositId: 'sbx_pi_1', status: 'settled', accountId: 'acc_1' } }),
      ],
      'POST /sandbox/payouts/po_1/status': () => ({ status: 200, body: { payoutId: 'po_1', status: 'settled', accountId: 'acc_1' } }),
    });
    const hevn = new Hevn({ key, email: EMAIL, environment: 'sandbox', fetch: fetchImpl, now: () => NOW });
    const client = hevn.externalWallets.client('cl_7YQ2Kf3mN8');

    const faucet = await hevn.own.sandbox.deposit({ amount: '0.50', accountId: 'acc_sub1' }, { idempotencyKey: 'faucet-1' });
    const wire = await client.sandbox.deposit({ amount: '1.00', bankId: 'bnk_1', remitter: 'Payer Inc' }, { idempotencyKey: 'wire-1' });
    const moved = await client.sandbox.payoutStatus('po_1', { status: 'settled' });

    assert.deepEqual([faucet.status, faucet.accountId, wire.accountId, moved.status], ['submitted', 'acc_sub1', 'acc_1', 'settled']);
    assert.deepEqual(calls[2]!.body, { amount: '0.50', accountId: 'acc_sub1' });
    assert.deepEqual([calls[2]!.headers['x-hevn-account'], calls[2]!.headers['idempotency-key']], ['cl_self', 'faucet-1']);
    assert.deepEqual(calls[3]!.body, { amount: '1.00', bankId: 'bnk_1', remitter: 'Payer Inc' });
    assert.equal(calls[3]!.headers['x-hevn-account'], 'cl_7YQ2Kf3mN8');
    assert.deepEqual(calls[4]!.body, { status: 'settled' });
  });

  it('refuses at compile time what the API refuses for a client', () => {
    const misuse = (hevn: Hevn) => {
      const linked = hevn.connect.client('cl_1');
      const external = hevn.externalWallets.client('cl_1');
      const debit = { token: 'USDC', amount: '1' };

      // @ts-expect-error a sub account is opened on the integrator account only: 403 account_not_controlled
      void linked.accounts.open({ label: 'customer-1' });
      // @ts-expect-error the same for a client created through the API
      void external.accounts.open({ label: 'customer-1' });
      // @ts-expect-error the developer key never co-signs a payout of a client: 403 account_not_controlled
      void linked.payouts.send({ contactId: 'ct_1', amount: '1' }, { debit });
      // @ts-expect-error nor confirms one
      void linked.payouts.confirm('po_1', 'signature');
      // @ts-expect-error a wallet-funded payout has no confirm: 400 invalid_request
      void external.payouts.confirm('po_1', 'signature');
      // @ts-expect-error a client's swap is priced, never booked: 403 account_not_controlled
      void linked.swaps.send({ sourceAccount: 'USDC', destinationAccount: 'EURC', amount: '1' }, { debit });
      // @ts-expect-error a client without a HEVN wallet has no swaps at all
      void external.swaps;
      // @ts-expect-error the holder signs for the main wallet: an account key, not an acc_ id
      void linked.payouts.book({ contactId: 'ct_1', amount: '1', sourceAccount: 'acc_1' }, { idempotencyKey: 'k' });
      // @ts-expect-error a wallet-funded payout names the external account that pays
      void external.payouts.book({ contactId: 'ct_1', amount: '1' }, { transfer: { from: EXTERNAL_WALLET } }, { idempotencyKey: 'k' });
      // @ts-expect-error and the transfer it expects
      void external.payouts.book({ contactId: 'ct_1', amount: '1', sourceAccount: 'acc_1' }, {}, { idempotencyKey: 'k' });
      // @ts-expect-error a bank deposit lands on the account of its bankId: accountId with it is 422
      void hevn.own.sandbox.deposit({ amount: '1', bankId: 'bnk_1', accountId: 'acc_1' });
      // @ts-expect-error a sign session names its payout
      void hevn.connect.session({ action: 'sign', redirectUri: 'https://partner.example/cb' });
      // @ts-expect-error and a link session names none
      void hevn.connect.session({ action: 'link', payoutId: 'po_1', redirectUri: 'https://partner.example/cb' });

      // @ts-expect-error the co-signing classes are built on the integrator account only
      void new Swaps(linked);
      // @ts-expect-error
      void new SignedPayouts(external);
      // @ts-expect-error
      void new OwnAccounts(linked);

      void hevn.own.accounts.open({ label: 'customer-1', asset: 'RD' });
      void hevn.own.accounts.register({ chain: 'base', address: EXTERNAL_WALLET });
      void hevn.own.payouts.send({ contactId: 'ct_1', amount: '1', sourceAccount: 'acc_1' }, { debit });
      void hevn.own.swaps.send({ sourceAccount: 'acc_1', destinationAccount: 'USDC', amount: '1' }, { debit });
      void external.accounts.register({ chain: 'sol', address: '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin' });
    };
    assert.equal(misuse.length, 1);
  });
});
