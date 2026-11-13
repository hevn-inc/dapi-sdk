import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  Abi,
  AuthorizationPayload,
  CanonicalJson,
  IntentRefused,
  IntentVerifier,
  TOKENS,
  UserOperation,
  type CoSignExpectation,
  type Debit,
  type DebitOperation,
  type EscrowActionResult,
  type Hex,
  type RefusalCode,
  type WalletTransfer,
} from '../src/index.ts';

import {
  BACKEND_PERSONAL_PAYLOAD,
  BACKEND_REPLAY_SAFE_HASH,
  BACKEND_SECP_PAYLOAD,
  DIGEST,
  EXTERNAL_WALLET,
  NOW,
  RECIPIENT,
  SANDBOX,
  SMART_WALLET,
  SUB_WALLET,
  USER_OP_HASH,
  VECTORS,
  approval,
  debit,
  debitPayout,
  intentPayout,
  moveSwap,
  payload,
  signed,
  subAccount,
  verifier,
  walletPayout,
  walletTransfer,
} from './fixtures.ts';

const DEBIT: CoSignExpectation = { debit: { token: 'USDC', amount: '5', address: RECIPIENT } };

function refusal(run: () => unknown): IntentRefused {
  try {
    run();
  } catch (error) {
    if (error instanceof IntentRefused) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

function refuses(code: RefusalCode, run: () => unknown): void {
  assert.equal(refusal(run).code, code);
}

describe('AuthorizationPayload', () => {
  it('reads payloads the backend encodes, byte for byte', () => {
    const secp = AuthorizationPayload.decode(BACKEND_SECP_PAYLOAD);
    assert.equal(secp.walletId, 'abc123xyz');
    assert.equal(secp.appId, SANDBOX.privyAppId);
    assert.equal(secp.expiresAt, 1773679531000);
    assert.deepEqual(secp.request.body, { method: 'secp256k1_sign', params: { hash: `0x${'ab'.repeat(32)}` } });
    assert.ok(CanonicalJson.bytes(secp.request).equals(secp.bytes));

    const personal = AuthorizationPayload.personalSign(AuthorizationPayload.decode(BACKEND_PERSONAL_PAYLOAD));
    assert.equal(personal.request.body.params.message, 'I am the owner of jürgen@exämple.com 42\t"x"');
    assert.equal(personal.idempotencyKey, 'developer-key-login:00ff:42');
  });

  it('refuses non-canonical bytes, so duplicate keys cannot hide a second hash', () => {
    const raw = Buffer.from(BACKEND_SECP_PAYLOAD, 'base64').toString();
    const spaced = Buffer.from(JSON.stringify(JSON.parse(raw), null, 1)).toString('base64');
    refuses('payload_not_canonical', () => AuthorizationPayload.decode(spaced));
    const duplicated = raw.replace('"params":{"hash"', `"params":{"hash":"0x${'cd'.repeat(32)}","hash"`);
    refuses('payload_not_canonical', () => AuthorizationPayload.decode(Buffer.from(duplicated).toString('base64')));
  });

  it('refuses anything but one wallet RPC call', () => {
    refuses('payload_unreadable', () => AuthorizationPayload.decode('not base64!'));
    refuses('not_wallet_rpc', () => AuthorizationPayload.decode(payload({ url: 'https://api.privy.io/v1/wallets/abc/rpc/../x' })));
    refuses('not_wallet_rpc', () => AuthorizationPayload.decode(payload({ url: 'https://evil.example/v1/wallets/abc/rpc' })));
    refuses('not_wallet_rpc', () => AuthorizationPayload.decode(payload({ extra: { extra: 1 } })));
    refuses('unexpected_rpc', () => AuthorizationPayload.decode(payload({ hash: '0x1234' })));
    const typed = CanonicalJson.bytes({
      version: 1,
      method: 'POST',
      url: 'https://api.privy.io/v1/wallets/abc/rpc',
      headers: { 'privy-app-id': SANDBOX.privyAppId, 'privy-request-expiry': String(NOW + 1000) },
      body: { method: 'eth_signTypedData_v4', params: { typed_data: {} } },
    }).toString('base64');
    refuses('unexpected_rpc', () => AuthorizationPayload.decode(typed));
  });
});

describe('IntentVerifier.coSign — debit', () => {
  it('accepts a debit that matches the intended payment', () => {
    const decoded = verifier().coSign(debitPayout(), DEBIT, 120_000);
    assert.equal(decoded.request.body.params.hash, USER_OP_HASH);
  });

  const changes: [string, Partial<Debit>][] = [
    ['address', { address: '0x2222222222222222222222222222222222222222' }],
    ['amount', { amount: '50.00', amountAtomic: '50000000' }],
    ['amountAtomic', { amountAtomic: '5000001' }],
    ['token', { token: 'EURC' }],
    ['chainId', { chainId: 8453 }],
  ];
  for (const [field, change] of changes) {
    it(`refuses a debit whose ${field} differs`, () => {
      const payout = debitPayout({ debit: { ...debitPayout().debit!, ...change } });
      const error = refusal(() => verifier().coSign(payout, DEBIT, 120_000));
      assert.equal(error.code, 'debit_mismatch');
      assert.equal(error.details.field, field);
    });
  }

  it('refuses an intent where a debit was expected, and the reverse', () => {
    refuses('authorization_kind', () => verifier().coSign(intentPayout(), DEBIT, 120_000));
    refuses('authorization_kind', () => verifier().coSign(debitPayout(), { intent: { smartWallet: SMART_WALLET } }, 120_000));
  });

  it('refuses another environment, a stale approval and an over-long window', () => {
    refuses('wrong_environment', () => verifier().coSign(debitPayout({ approval: approval({ appId: 'cmnueil3100ix0djpyc86514h' }) }), DEBIT, 120_000));
    refuses('approval_expired', () => verifier(NOW + 121_000).coSign(debitPayout(), DEBIT, 120_000));
    refuses('approval_window', () => verifier().coSign(debitPayout({ approval: approval({ expiry: NOW + 3_600_000 }) }), DEBIT, 120_000));
    const lying = { ...approval(), expiresAt: new Date(NOW + 60_000).toISOString() };
    refuses('expiry_mismatch', () => verifier().coSign(debitPayout({ approval: lying }), DEBIT, 120_000));
  });

  it('checks the quote when asked', () => {
    verifier().coSign(debitPayout(), { ...DEBIT, quote: { fromAmount: '5', maxFeeAmount: '0.10' } }, 120_000);
    refuses('quote_mismatch', () => verifier().coSign(debitPayout(), { ...DEBIT, quote: { toAmount: '6' } }, 120_000));
  });
});

describe('UserOperation', () => {
  const cases = [VECTORS.main, VECTORS.sub, VECTORS.mixed, VECTORS.coOwner];

  it('hashes an operation to the hash the backend computes for it', () => {
    for (const vector of cases) assert.equal(UserOperation.hash(vector.operation as DebitOperation, VECTORS.chainId), vector.hash);
    assert.notEqual(UserOperation.hash(VECTORS.main.operation as DebitOperation, 8453), VECTORS.main.hash);
  });

  it('decodes and encodes executeBatch as the backend does', () => {
    for (const vector of cases) {
      const callData = Buffer.from(vector.operation.callData.slice(2), 'hex');
      const calls = UserOperation.calls(callData);
      assert.deepEqual(
        calls.map((call) => ({ target: call.target, value: String(call.value), data: `0x${call.data.toString('hex')}` })),
        vector.calls.map((call) => ({ ...call, target: call.target.toLowerCase() })),
      );
      assert.ok(UserOperation.batch(calls).equals(callData));
    }
  });

  it('reads the one transfer of a funding operation', () => {
    const [call] = UserOperation.calls(Buffer.from(VECTORS.main.operation.callData.slice(2), 'hex'));
    assert.deepEqual(UserOperation.transfer(call!), { token: VECTORS.token.toLowerCase(), to: VECTORS.recipient, amount: BigInt(VECTORS.amountAtomic) });
  });

  it('refuses callData that is not one canonical executeBatch', () => {
    const callData = Buffer.from(VECTORS.main.operation.callData.slice(2), 'hex');
    const patched = (offset: number, byte: number) => {
      const copy = Buffer.from(callData);
      copy[offset] = byte;
      return copy;
    };
    refuses('operation_mismatch', () => UserOperation.calls(patched(0, 0xb6)));
    refuses('operation_mismatch', () => UserOperation.calls(patched(4 + 31, 0x40)));
    refuses('operation_mismatch', () => UserOperation.calls(patched(4 + 63, 0x02)));
    refuses('operation_mismatch', () => UserOperation.calls(patched(4 + 96, 0x01)));
    refuses('operation_mismatch', () => UserOperation.calls(patched(callData.length - 1, 0x01)));
    refuses('operation_mismatch', () => UserOperation.calls(Buffer.concat([callData, Buffer.alloc(32)])));
    refuses('operation_mismatch', () => UserOperation.calls(callData.subarray(0, callData.length - 32)));
  });
});

describe('IntentVerifier.coSign — the operation a debit signs', () => {
  const USDC = TOKENS.USDC!.addresses[SANDBOX.chainId]!;
  const EURC = TOKENS.EURC!.addresses[SANDBOX.chainId]!;
  const OTHER = '0x2222222222222222222222222222222222222222';
  const transfer = UserOperation.transferCall({ token: USDC, to: RECIPIENT, amount: 5_000_000n });
  const approve = Buffer.concat([Abi.selector('approve(address,uint256)'), Abi.address(OTHER), Abi.uint(Abi.MAX_UINT)]);
  const check = (described: Debit, expected: CoSignExpectation = DEBIT) => verifier().coSign(debitPayout(signed(described)), expected, 120_000);
  const field = (described: Debit, expected: CoSignExpectation = DEBIT) => {
    const error = refusal(() => check(described, expected));
    assert.equal(error.code, 'operation_mismatch');
    return error.details.field;
  };

  it('accepts operations the backend built, from the main wallet and from a sub account it deploys', () => {
    const main = { ...debit(), operation: VECTORS.main.operation as DebitOperation };
    const sub = { ...debit({ from: SUB_WALLET }), operation: VECTORS.sub.operation as DebitOperation };
    verifier().coSign(
      debitPayout({ debit: main, approval: approval({ hash: VECTORS.main.hash }) }),
      { debit: { ...DEBIT.debit!, from: SMART_WALLET } },
      120_000,
    );
    verifier().coSign(debitPayout({ debit: sub, approval: approval({ hash: VECTORS.sub.hash }) }), { debit: { ...DEBIT.debit!, from: SUB_WALLET } }, 120_000);
  });

  it('refuses a debit without its operation', () => {
    const bare = debitPayout({ debit: { ...debit(), operation: undefined as never } });
    const error = refusal(() => verifier().coSign(bare, DEBIT, 120_000));
    assert.deepEqual([error.code, error.details.field], ['operation_mismatch', 'operation']);
  });

  it('refuses an approval that signs another hash than the operation', () => {
    const payout = debitPayout({ approval: approval({ hash: `0x${'ab'.repeat(32)}` }) });
    assert.equal(refusal(() => verifier().coSign(payout, DEBIT, 120_000)).details.field, 'hash');
    const renonced = debitPayout({ debit: { ...debit(), operation: { ...debit().operation, nonce: '0x1' } } });
    assert.equal(refusal(() => verifier().coSign(renonced, DEBIT, 120_000)).details.field, 'hash');
  });

  it('refuses an operation hashed for another chain or another entry point', () => {
    const mainnet = debitPayout({ approval: approval({ hash: UserOperation.hash(debit().operation, 8453) }) });
    assert.equal(refusal(() => verifier().coSign(mainnet, DEBIT, 120_000)).details.field, 'hash');
    assert.equal(field(debit({ operation: { entryPoint: '0x0000000071727De22E5E9d8BAf0edAc6f37da032' } })), 'entryPoint');
  });

  it('refuses an operation whose transfer differs from the described debit', () => {
    const calls = (token: Hex, to: Hex, amount: bigint) => ({ calls: [UserOperation.transferCall({ token, to, amount })] });
    assert.equal(field(debit(calls(USDC, RECIPIENT, 50_000_000n))), 'amount');
    assert.equal(field(debit(calls(USDC, OTHER, 5_000_000n))), 'recipient');
    assert.equal(field(debit(calls(EURC, RECIPIENT, 5_000_000n))), 'token');
  });

  it('refuses an operation that does anything besides the one transfer', () => {
    assert.equal(field(debit({ calls: [transfer, { target: USDC, value: 0n, data: approve }] })), 'calls');
    assert.equal(field(debit({ calls: [transfer, transfer] })), 'calls');
    assert.equal(field(debit({ calls: [] })), 'calls');
    assert.equal(field(debit({ calls: [{ target: USDC, value: 0n, data: approve }] })), 'call');
    assert.equal(field(debit({ calls: [{ ...transfer, data: Buffer.concat([transfer.data, Buffer.alloc(32)]) }] })), 'call');
    assert.equal(field(debit({ calls: [{ ...transfer, value: 1n }] })), 'value');
  });

  it('refuses an operation sent by another wallet than the one asked to pay', () => {
    const fromMain = { debit: { ...DEBIT.debit!, from: SMART_WALLET } };
    const fromSub = { debit: { ...DEBIT.debit!, from: SUB_WALLET } };
    check(debit({ from: SUB_WALLET }), fromSub);
    assert.equal(refusal(() => check(debit(), fromSub)).details.field, 'sourceAddress');
    assert.equal(refusal(() => check(debit({ from: SUB_WALLET }), fromMain)).details.field, 'sourceAddress');
    assert.equal(field({ ...debit(), sourceAddress: SUB_WALLET }, fromSub), 'sender');
    assert.equal(field({ ...debit({ from: SUB_WALLET }), sourceAddress: SMART_WALLET }, fromMain), 'sender');
  });

  it('refuses an operation that reaches the wallet through another one', () => {
    const wrapped = { ...debit(), operation: VECTORS.coOwner.operation as DebitOperation };
    const payout = debitPayout({ debit: wrapped, approval: approval({ hash: VECTORS.coOwner.hash }) });
    assert.equal(refusal(() => verifier().coSign(payout, DEBIT, 120_000)).details.field, 'sender');
    const inner = { ...wrapped, sourceAddress: wrapped.operation.sender };
    assert.equal(refusal(() => verifier().coSign(debitPayout({ debit: inner, approval: payout.approval }), DEBIT, 120_000)).details.field, 'token');
  });

  it('refuses a deployment through anything but the known factory, and never trusts it for the sender', () => {
    const initCode = VECTORS.sub.operation.initCode as Hex;
    check(debit({ from: SUB_WALLET, operation: { initCode } }), { debit: { ...DEBIT.debit!, from: SUB_WALLET } });
    assert.equal(field(debit({ operation: { initCode: `0x${'99'.repeat(20)}${initCode.slice(42)}` } })), 'initCode');
    assert.equal(field(debit({ operation: { initCode: `${initCode.slice(0, 42)}deadbeef` as Hex } })), 'initCode');
    assert.equal(refusal(() => check(debit({ operation: { initCode } }), { debit: { ...DEBIT.debit!, from: SUB_WALLET } })).details.field, 'sourceAddress');
  });

  it('refuses malformed operation fields', () => {
    assert.equal(field(debit({ operation: { nonce: '12' as Hex } })), 'nonce');
    assert.equal(field(debit({ operation: { callData: '0x123' } })), 'callData');
    assert.equal(field(debit({ operation: { sender: '0x12' } })), 'sender');
  });
});

describe('IntentVerifier.coSign — intent', () => {
  it('matches the backend replay-safe wrap', () => {
    assert.equal(IntentVerifier.replaySafeHash(SMART_WALLET, 84532, DIGEST), BACKEND_REPLAY_SAFE_HASH);
  });

  it('accepts an approval that signs intent.digest wrapped for the client wallet', () => {
    verifier().coSign(intentPayout(), { intent: { smartWallet: SMART_WALLET }, quote: { fromAmount: '500', toCurrency: 'EUR', minToAmount: '460' } }, 120_000);
  });

  it('tells the custodial balance from a wallet debit priced in the same currency', () => {
    const intent = { intent: { smartWallet: SMART_WALLET } };
    verifier().coSign(intentPayout(), { ...intent, quote: { fromCurrency: 'USD', sourceAccount: 'FDIC_USD' } }, 120_000);
    const error = refusal(() => verifier().coSign(intentPayout(), { ...intent, quote: { fromCurrency: 'USD', sourceAccount: 'USDC' } }, 120_000));
    assert.equal(error.code, 'quote_mismatch');
    assert.equal(error.details.field, 'sourceAccount');
  });

  it('refuses the raw digest, another wallet and another chain', () => {
    const intent = { intent: { smartWallet: SMART_WALLET } };
    refuses('intent_mismatch', () => verifier().coSign(intentPayout({ approval: approval({ hash: DIGEST }) }), intent, 120_000));
    refuses('intent_mismatch', () => verifier().coSign(intentPayout(), { intent: { smartWallet: '0x9999999999999999999999999999999999999999' } }, 120_000));
    const mainnet = intentPayout({ approval: approval({ hash: IntentVerifier.replaySafeHash(SMART_WALLET, 8453, DIGEST) }) });
    refuses('intent_mismatch', () => verifier().coSign(mainnet, intent, 120_000));
  });
});

describe('IntentVerifier.walletTransfer', () => {
  const WALLET: CoSignExpectation = { transfer: { from: EXTERNAL_WALLET, amount: '5' } };

  it('accepts the transfer the source account was asked to send', () => {
    const transfer = verifier().walletTransfer(walletPayout(), { ...WALLET, quote: { fromAmount: '5' } });
    assert.equal(transfer.amountAtomic, '5000000');
    assert.equal(
      verifier().walletTransfer(walletPayout(), { transfer: { from: EXTERNAL_WALLET.toLowerCase() as typeof EXTERNAL_WALLET } }).toAddress,
      transfer.toAddress,
    );
  });

  const changes: [string, Partial<WalletTransfer>][] = [
    ['chainId', { chainId: 8453 }],
    ['token', { token: 'EURC' }],
    ['tokenAddress', { tokenAddress: '0x4444444444444444444444444444444444444444' }],
    ['fromAddress', { fromAddress: '0x2222222222222222222222222222222222222222' }],
    ['toAddress', { toAddress: EXTERNAL_WALLET }],
    ['toAddress', { toAddress: walletTransfer().tokenAddress }],
    ['amount', { amount: '50.00', amountAtomic: '50000000' }],
    ['amountAtomic', { amountAtomic: '5000001' }],
    ['amount', { amount: '0', amountAtomic: '0' }],
    ['expiresAt', { expiresAt: new Date(NOW - 1).toISOString() }],
    ['expiresAt', { expiresAt: 'soon' }],
  ];
  for (const [field, change] of changes) {
    it(`refuses a transfer whose ${field} is ${JSON.stringify(Object.values(change)[0])}`, () => {
      const error = refusal(() => verifier().walletTransfer(walletPayout({ transfer: walletTransfer(change) }), WALLET));
      assert.equal(error.code, 'transfer_mismatch');
      assert.equal(error.details.field, field);
    });
  }

  it('refuses a wallet-funded payout that was not expected, or one without its transfer', () => {
    refuses('authorization_kind', () => verifier().walletTransfer(walletPayout(), DEBIT));
    refuses('authorization_kind', () => verifier().walletTransfer(walletPayout(), { ...WALLET, allow: ['debit'] }));
    refuses('authorization_kind', () => verifier().walletTransfer(debitPayout(), WALLET));
    refuses('authorization_kind', () => verifier().walletTransfer(walletPayout({ approval: approval() }), WALLET));
    refuses('transfer_mismatch', () => verifier().walletTransfer(walletPayout({ transfer: null }), WALLET));
    refuses('quote_mismatch', () => verifier().walletTransfer(walletPayout(), { ...WALLET, quote: { fromAmount: '6' } }));
  });

  it('never lets a wallet answer through the signed path', () => {
    refuses('payload_unreadable', () => verifier().coSign(walletPayout(), DEBIT, 120_000));
    refuses('authorization_kind', () => verifier().coSign(walletPayout({ approval: approval() }), DEBIT, 120_000));
    refuses('authorization_kind', () => verifier().coSign(walletPayout({ approval: approval() }), { ...WALLET, allow: ['wallet'] }, 120_000));
  });
});

describe('IntentVerifier.subAccount', () => {
  it('accepts the sub account that was asked for', () => {
    assert.deepEqual(verifier().subAccount(subAccount(), 'acc_sub1'), subAccount());
  });

  const changes: [string, Parameters<typeof subAccount>[0]][] = [
    ['accountId', { accountId: 'acc_other' }],
    ['kind', { kind: 'external' }],
    ['chain', { chain: 'arb' }],
    ['address', { address: 'not-an-address' }],
  ];
  for (const [field, change] of changes) {
    it(`refuses an account whose ${field} is ${JSON.stringify(Object.values(change!)[0])}`, () => {
      const error = refusal(() => verifier().subAccount(subAccount(change), 'acc_sub1'));
      assert.equal(error.code, 'account_mismatch');
      assert.equal(error.details.field, field);
    });
  }

  it('refuses a read that answered nothing', () => {
    refuses('account_mismatch', () => verifier().subAccount(null, 'acc_sub1'));
  });
});

describe('IntentVerifier.move', () => {
  const asked = { sourceAccount: 'acc_sub1', destinationAccount: 'USDC' } as const;

  it('accepts a move that names both accounts, one for one and without a fee', () => {
    assert.deepEqual(verifier().move(moveSwap(), asked), moveSwap());
  });

  it('refuses a move booked on another source or destination', () => {
    assert.equal(refusal(() => verifier().move(moveSwap({ sourceAccount: 'USDC' }), asked)).details.field, 'sourceAccount');
    assert.equal(refusal(() => verifier().move(moveSwap({ sourceAccount: 'acc_sub2' }), asked)).details.field, 'sourceAccount');
    assert.equal(refusal(() => verifier().move(moveSwap({ destinationAccount: 'acc_sub2' }), asked)).details.field, 'destinationAccount');
  });

  it('refuses a move that converts, shrinks or charges', () => {
    const quote = moveSwap().quote;
    const field = (change: Partial<typeof quote>) => refusal(() => verifier().move(moveSwap({ quote: { ...quote, ...change } }), asked)).details.field;
    assert.equal(field({ toCurrency: 'EURC' }), 'quote.toCurrency');
    assert.equal(field({ toAmount: '4.99' }), 'quote.toAmount');
    assert.equal(field({ feeAmount: '0.01' }), 'quote.feeAmount');
  });
});

describe('IntentVerifier.login', () => {
  const email = 'dev@example.com';
  const nonce = 481923756104;
  const requestExpiry = NOW + 120_000;
  const expected = { email, nonce, requestExpiry };
  const challenge = (message: string, key = `developer-key-login:00ff:${nonce}`) => ({
    challengeId: 'c1',
    payload: payload({ message, expiry: requestExpiry, idempotencyKey: key }),
    expiresAt: new Date(requestExpiry).toISOString(),
  });

  it('accepts the ownership proof for this email and nonce', () => {
    assert.equal(verifier().login(challenge(`I am the owner of ${email} ${nonce}`), expected).request.body.method, 'personal_sign');
  });

  it('refuses a challenge that signs anything else', () => {
    refuses('challenge_mismatch', () => verifier().login(challenge(`I am the owner of other@example.com ${nonce}`), expected));
    refuses('challenge_mismatch', () => verifier().login(challenge(`I am the owner of ${email} ${nonce}`, 'x:1'), expected));
    refuses('unexpected_rpc', () => verifier().login({ challengeId: 'c1', payload: payload({ expiry: requestExpiry }), expiresAt: '' }, expected));
  });
});

describe('IntentVerifier.escrow', () => {
  const result = (overrides: Partial<EscrowActionResult['action']> = {}): EscrowActionResult => ({
    deal: {} as EscrowActionResult['deal'],
    action: {
      action: 'capture',
      idempotencyKey: 'order-1-capture',
      status: 'awaitingSignature',
      amount: '40.000000',
      feeBps: 250,
      approval: approval({ expiry: NOW + 60_000 }),
      ...overrides,
    },
    events: [],
  });

  it('accepts the action that was asked for', () => {
    verifier().escrow(result(), { action: 'capture', amount: '40', feeBps: 250, idempotencyKey: 'order-1-capture' });
  });

  it('refuses another verb, amount, fee or a 120s approval', () => {
    refuses('escrow_mismatch', () => verifier().escrow(result({ action: 'refund' }), { action: 'capture', amount: '40' }));
    refuses('escrow_mismatch', () => verifier().escrow(result(), { action: 'capture', amount: '41' }));
    refuses('escrow_mismatch', () => verifier().escrow(result(), { action: 'capture', amount: '40', feeBps: 0 }));
    refuses('approval_window', () => verifier().escrow(result({ approval: approval() }), { action: 'capture', amount: '40' }));
  });
});
