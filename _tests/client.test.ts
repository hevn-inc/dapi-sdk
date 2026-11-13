import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { DeveloperKey, Hevn, HevnApiError, IntentRefused, PublicKeys, type Fetch } from '../src/index.ts';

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
    const hevn = Hevn.connect({ key, email: EMAIL, environment: 'sandbox', fetch: fetchImpl, now: () => NOW });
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
    const hevn = Hevn.connect({ key, email: EMAIL, environment: 'sandbox', fetch: fetchImpl, now: () => NOW });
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
    const hevn = Hevn.connect({ key, email: EMAIL, environment: 'sandbox', fetch: fetchImpl, now: () => NOW });

    const client = await hevn.clients.link<{ id: string; code: string }>('jwt-code');
    const { prepared, receipt } = await hevn
      .actingAs(client.id)
      .payouts.send({ contactId: 'ct_1', amount: '5.00' }, { debit: { token: 'USDC', amount: '5', address: RECIPIENT } }, { idempotencyKey: 'pay-1' });

    assert.deepEqual(client, { id: 'cl_holder', code: 'jwt-code' });
    assert.equal(prepared.authorization, 'client');
    assert.deepEqual(receipt, { id: 'po_1', status: 'awaitingSignature' });
    assert.deepEqual(
      calls.map((call) => `${call.method} ${call.path}`),
      ['POST /auth/challenge', 'POST /auth/token', 'POST /clients/link', 'POST /payouts'],
    );
  });

  it('creates a sign-in session for the browser window', async () => {
    const created = { url: 'https://sandbox.gethevn.com/connect?session=jwt', state: 'nonce-1', expiresAt: '2026-10-23T10:10:00Z' };
    const { calls, fetchImpl } = fakeApi({
      ...loginHandlers(),
      'POST /connect/sessions': () => ({ status: 201, body: created }),
    });
    const hevn = Hevn.connect({ key, email: EMAIL, environment: 'sandbox', fetch: fetchImpl, now: () => NOW });

    const issued = await hevn.connect.sessions.create({ action: 'sign', payoutId: 'po_1', redirectUri: 'https://partner.example/cb' });

    assert.deepEqual(issued, created);
    assert.deepEqual(calls[2].body, { action: 'sign', payoutId: 'po_1', redirectUri: 'https://partner.example/cb' });
    assert.equal(calls[2].headers['x-hevn-account'], undefined);
  });

  it('prepares, verifies, signs and confirms a payout until it settles', async () => {
    const prepared = debitPayout();
    const { calls, fetchImpl } = fakeApi({
      ...loginHandlers(),
      'GET /client': () => ({ status: 200, body: { id: 'cl_7YQ2Kf3mN8', status: 'ready', baseSmartWallet: SMART_WALLET } }),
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
    const hevn = Hevn.connect({ key, email: EMAIL, environment: 'sandbox', fetch: fetchImpl, now: () => NOW });
    const { receipt } = await hevn
      .actingAs('cl_7YQ2Kf3mN8')
      .payouts.send({ contactId: 'ct_1', amount: '5.00' }, { debit: { token: 'USDC', amount: '5', address: RECIPIENT } }, { idempotencyKey: 'pay-1' });

    assert.equal(receipt.status, 'settled');
    assert.equal(receipt.transactionHash, '0xfeed');
    const open = calls.find((call) => call.path === '/payouts')!;
    assert.equal(open.headers['idempotency-key'], 'pay-1');
    assert.equal(open.headers['x-hevn-account'], 'cl_7YQ2Kf3mN8');
    assert.deepEqual(open.body, { contactId: 'ct_1', amount: '5.00', publicKey: key.publicKey });
  });

  it('never confirms a payout whose debit pays someone else', async () => {
    const hijacked = debitPayout({ debit: { ...debitPayout().debit!, address: '0x2222222222222222222222222222222222222222' } });
    const { calls, fetchImpl } = fakeApi({
      ...loginHandlers(),
      'GET /client': () => ({ status: 200, body: { id: 'cl_7YQ2Kf3mN8', status: 'ready', baseSmartWallet: SMART_WALLET } }),
      'POST /payouts': () => ({ status: 201, body: hijacked }),
    });
    const hevn = Hevn.connect({ key, email: EMAIL, environment: SANDBOX, fetch: fetchImpl, now: () => NOW });
    const sending = hevn
      .actingAs('cl_7YQ2Kf3mN8')
      .payouts.send({ contactId: 'ct_1', amount: '5' }, { debit: { token: 'USDC', amount: '5', address: RECIPIENT } });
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
    const hevn = Hevn.connect({ key, email: EMAIL, environment: 'sandbox', fetch: fetchImpl, now: () => NOW });
    const { receipt } = await hevn.payouts.send({ contactId: 'ct_1', amount: '5' }, { debit: { token: 'USDC', amount: '5' } }, { idempotencyKey: 'pay-2' });
    assert.equal(receipt.status, 'settled');
    assert.equal(receipt.transactionHash, '0xdone');
    const opens = calls.filter((call) => call.path === '/payouts');
    assert.deepEqual(
      opens.map((call) => call.headers['idempotency-key']),
      ['pay-2', 'pay-2'],
    );
  });

  it('registers, lists, reads and archives external accounts of the selected client', async () => {
    const account = { accountId: 'acc_1', chain: 'base', address: EXTERNAL_WALLET, label: 'Treasury', balance: '12.50', createdAt: '2026-11-01T10:00:00Z' };
    const { calls, fetchImpl } = fakeApi({
      ...loginHandlers(),
      'POST /client/accounts': () => ({ status: 201, body: account }),
      'GET /client/accounts?limit=10': () => ({ status: 200, body: { items: [account], nextCursor: 'c2' } }),
      'GET /client/accounts/acc_1': () => ({ status: 200, body: account }),
      'DELETE /client/accounts/acc_1': () => ({ status: 200, body: account }),
    });
    const client = Hevn.connect({ key, email: EMAIL, environment: 'sandbox', fetch: fetchImpl, now: () => NOW }).actingAs('cl_7YQ2Kf3mN8');

    const created = await client.accounts.create({ chain: 'base', address: EXTERNAL_WALLET, label: 'Treasury' }, { idempotencyKey: 'acc-key-1' });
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

  it('opens a sub account by kind and label, and reads it back as a sub account', async () => {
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
          clientId: 'cl_7YQ2Kf3mN8',
          baseSmartWallet: SMART_WALLET,
          accounts: [
            { account: 'USDC', balance: '4.00', usdValue: '4.00' },
            { account: 'USDC', balance: '25.00', usdValue: '25.00', accountId: 'acc_sub1' },
          ],
          totalUsd: '29.00',
        },
      }),
    });
    const client = Hevn.connect({ key, email: EMAIL, environment: 'sandbox', fetch: fetchImpl, now: () => NOW }).actingAs('cl_7YQ2Kf3mN8');

    const created = await client.accounts.create({ kind: 'sub', label: 'Investor 1042' });
    const again = await client.accounts.create({ kind: 'sub', label: 'Investor 1042' });
    const inRd = await client.accounts.create({ kind: 'sub', label: 'Investor 1043', asset: 'RD' });
    const sub = await client.accounts.sub(created.accountId);
    const balance = await client.clients.balance();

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
    await assert.rejects(client.accounts.sub('acc_1'), { code: 'account_mismatch' });
    await assert.rejects(client.accounts.archive('acc_sub1'), { status: 409, code: 'account_archive_unsupported' });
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
    const client = Hevn.connect({ key, email: EMAIL, environment: 'sandbox', fetch: fetchImpl, now: () => NOW }).actingAs('cl_7YQ2Kf3mN8');
    const input = { contactId: 'ct_1', amount: '5.00', sourceAccount: 'acc_sub1' };
    const expected = { token: 'USDC', amount: '5', address: RECIPIENT } as const;

    const { receipt } = await client.payouts.send(input, { debit: expected }, { idempotencyKey: 'pay-s1' });
    await assert.rejects(client.payouts.send(input, { debit: expected, intent: 'client', allow: ['debit', 'intent'] }), { code: 'authorization_kind' });
    await assert.rejects(client.payouts.send(input, { debit: expected }), { code: 'authorization_kind' });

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
      'GET /client': () => ({ status: 200, body: { id: 'cl_7YQ2Kf3mN8', status: 'ready', baseSmartWallet: SMART_WALLET } }),
      'POST /payouts': [
        () => ({ status: 201, body: fromMain }),
        () => ({ status: 201, body: mislabelled }),
        () => ({ status: 201, body: debitPayout(signed(debit({ from: SUB_WALLET }))) }),
        () => ({ status: 201, body: debitPayout({ debit: { ...debit(), operation: undefined as never } }) }),
      ],
    });
    const client = Hevn.connect({ key, email: EMAIL, environment: 'sandbox', fetch: fetchImpl, now: () => NOW }).actingAs('cl_7YQ2Kf3mN8');
    const expected = { token: 'USDC', amount: '5', address: RECIPIENT } as const;
    const fromSub = { contactId: 'ct_1', amount: '5.00', sourceAccount: 'acc_sub1' };

    await assert.rejects(client.payouts.send(fromSub, { debit: expected }), refusedOver('debit_mismatch', 'sourceAddress'));
    await assert.rejects(client.payouts.send(fromSub, { debit: expected }), refusedOver('operation_mismatch', 'sender'));
    await assert.rejects(client.payouts.send({ contactId: 'ct_1', amount: '5.00' }, { debit: expected }), { code: 'debit_mismatch' });
    await assert.rejects(client.payouts.send({ contactId: 'ct_1', amount: '5.00' }, { debit: expected }), { code: 'operation_mismatch' });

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
      'GET /client': () => ({ status: 200, body: { id: 'cl_7YQ2Kf3mN8', status: 'ready', baseSmartWallet: SMART_WALLET } }),
      'POST /swaps': [
        () => ({ status: 201, body: moveSwap() }),
        () => ({ status: 201, body: moveSwap({ id: 'sw_2', destinationAccount: 'acc_sub2', ...signed(debit({ from: SUB_WALLET, to: SECOND_SUB_WALLET })) }) }),
      ],
      'POST /swaps/sw_1/confirm': () => ({ status: 200, body: { id: 'sw_1', status: 'settled', transactionHash: '0xfeed' } }),
      'POST /swaps/sw_2/confirm': () => ({ status: 200, body: { id: 'sw_2', status: 'settled', transactionHash: '0xbeef' } }),
    });
    const client = Hevn.connect({ key, email: EMAIL, environment: 'sandbox', fetch: fetchImpl, now: () => NOW }).actingAs('cl_7YQ2Kf3mN8');
    const expected = { token: 'USDC', amount: '5' };

    const toMain = await client.swaps.send(
      { sourceAccount: 'acc_sub1', destinationAccount: 'USDC', amount: '5.00' },
      { debit: expected },
      { idempotencyKey: 'mv-1' },
    );
    const toSub = await client.swaps.send(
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

  it('never signs a move that pays another address, leaves another account, or is not a debit', async () => {
    const elsewhere = { ...moveSwap().debit!, address: RECIPIENT };
    const signedAsIntent = moveSwap({ authorization: 'intent', debit: null, intent: { digest: DIGEST, settles: 'message_signature' } });
    const { calls, fetchImpl } = fakeApi({
      ...loginHandlers(),
      'GET /client/accounts/acc_sub1': () => ({ status: 200, body: subAccount() }),
      'GET /client/accounts/acc_1': () => ({ status: 200, body: subAccount({ accountId: 'acc_1', kind: 'external', address: EXTERNAL_WALLET }) }),
      'GET /client/accounts/acc_twin': () => ({ status: 200, body: subAccount({ accountId: 'acc_twin' }) }),
      'GET /client': () => ({ status: 200, body: { id: 'cl_7YQ2Kf3mN8', status: 'ready', baseSmartWallet: SMART_WALLET } }),
      'POST /swaps': [
        () => ({ status: 201, body: moveSwap({ debit: elsewhere }) }),
        () => ({ status: 201, body: moveSwap({ sourceAccount: 'USDC' }) }),
        () => ({ status: 201, body: signedAsIntent }),
        () => ({ status: 201, body: moveSwap(signed(debit({ to: SMART_WALLET }))) }),
      ],
    });
    const client = Hevn.connect({ key, email: EMAIL, environment: 'sandbox', fetch: fetchImpl, now: () => NOW }).actingAs('cl_7YQ2Kf3mN8');
    const out = { sourceAccount: 'acc_sub1', destinationAccount: 'USDC', amount: '5.00' };
    const expected = { token: 'USDC', amount: '5' };

    await assert.rejects(client.swaps.send(out, { debit: expected }), { code: 'debit_mismatch' });
    await assert.rejects(client.swaps.send(out, { debit: expected }), { code: 'account_mismatch' });
    await assert.rejects(client.swaps.send(out, { debit: expected, intent: 'client' }), { code: 'authorization_kind' });
    await assert.rejects(client.swaps.send(out, { debit: { ...expected, address: RECIPIENT } }), { code: 'account_mismatch' });
    await assert.rejects(client.swaps.send(out, { debit: expected }), refusedOver('debit_mismatch', 'sourceAddress'));
    await assert.rejects(client.swaps.send(out, { debit: { ...expected, from: SMART_WALLET } }), { code: 'account_mismatch' });
    await assert.rejects(client.swaps.send(out, {}), { code: 'authorization_kind' });
    await assert.rejects(client.swaps.send({ ...out, sourceAccount: 'acc_1' }, { debit: expected }), { code: 'account_mismatch' });
    await assert.rejects(client.swaps.send({ ...out, destinationAccount: 'acc_twin' }, { debit: expected }), { code: 'account_mismatch' });

    assert.equal(calls.filter((call) => call.path === '/swaps').length, 4);
    assert.equal(
      calls.some((call) => call.path.endsWith('/confirm')),
      false,
    );
  });

  it('returns the transfer of a wallet-funded payout without signing or confirming anything', async () => {
    const { calls, fetchImpl } = fakeApi({ ...loginHandlers(), 'POST /payouts': () => ({ status: 201, body: walletPayout() }) });
    const hevn = Hevn.connect({ key, email: EMAIL, environment: 'sandbox', fetch: fetchImpl, now: () => NOW });

    const { prepared, receipt, transfer } = await hevn
      .actingAs('cl_7YQ2Kf3mN8')
      .payouts.send(
        { contactId: 'ct_1', amount: '5.00', sourceAccount: 'acc_1' },
        { transfer: { from: EXTERNAL_WALLET, amount: '5' }, quote: { fromAmount: '5' } },
        { idempotencyKey: 'pay-w1' },
      );

    assert.equal(prepared.authorization, 'wallet');
    assert.deepEqual(receipt, { id: 'po_1', status: 'awaitingSignature' });
    assert.deepEqual(transfer, walletTransfer());
    assert.deepEqual(
      calls.map((call) => `${call.method} ${call.path}`),
      ['POST /auth/challenge', 'POST /auth/token', 'POST /payouts'],
    );
    assert.equal(calls[2]!.body!.sourceAccount, 'acc_1');
  });

  it('refuses a wallet transfer from another address, and one nobody expected', async () => {
    const hijacked = walletPayout({ transfer: walletTransfer({ fromAddress: '0x2222222222222222222222222222222222222222' }) });
    const { calls, fetchImpl } = fakeApi({
      ...loginHandlers(),
      'POST /payouts': [() => ({ status: 201, body: hijacked }), () => ({ status: 201, body: walletPayout() })],
    });
    const client = Hevn.connect({ key, email: EMAIL, environment: 'sandbox', fetch: fetchImpl, now: () => NOW }).actingAs('cl_7YQ2Kf3mN8');

    const input = { contactId: 'ct_1', amount: '5', sourceAccount: 'acc_1' };
    await assert.rejects(client.payouts.send(input, { transfer: { from: EXTERNAL_WALLET, amount: '5' } }), { code: 'transfer_mismatch' });
    await assert.rejects(client.payouts.send(input, { debit: { token: 'USDC', amount: '5', address: RECIPIENT } }), { code: 'authorization_kind' });
    assert.equal(
      calls.some((call) => call.path.endsWith('/confirm')),
      false,
    );
  });

  it('answers a replayed wallet-funded payout that already moved as it stands', async () => {
    const funded = walletPayout({ status: 'submitted', transfer: null });
    const { fetchImpl } = fakeApi({ ...loginHandlers(), 'POST /payouts': () => ({ status: 200, body: funded }) });
    const hevn = Hevn.connect({ key, email: EMAIL, environment: 'sandbox', fetch: fetchImpl, now: () => NOW });

    const settlement = await hevn.payouts.send({ contactId: 'ct_1', amount: '5', sourceAccount: 'acc_1' }, { transfer: { from: EXTERNAL_WALLET } });

    assert.deepEqual(settlement.receipt, { id: 'po_1', status: 'submitted' });
    assert.equal(settlement.transfer, undefined);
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
    const client = Hevn.connect({ key, email: EMAIL, environment: 'sandbox', fetch: fetchImpl, now: () => NOW }).actingAs('cl_7YQ2Kf3mN8');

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
    const hevn = Hevn.connect({ key, email: EMAIL, environment: 'sandbox', fetch: fetchImpl, now: () => NOW });

    const created = await hevn.clients.create({ name: 'Northwind LLC', email: 'ops@northwind.example' }, { idempotencyKey: 'client-1' });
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
    const hevn = Hevn.connect({ key, email: EMAIL, environment: 'sandbox', fetch: fetchImpl, now: () => NOW });
    await assert.rejects(hevn.contacts.get('ct_9'), (error: unknown) => error instanceof HevnApiError && error.status === 404 && error.code === 'not_found');
  });
});
