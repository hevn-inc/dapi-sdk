import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  AuthorizationPayload,
  CanonicalJson,
  IntentRefused,
  IntentVerifier,
  UserOperation,
  type DebitTerms,
  type Hex,
  type PreparedUserOperation,
  type RefusalCode,
  type SigningPayload,
} from '../src/index.ts';

import {
  BACKEND_PERSONAL_PAYLOAD,
  BACKEND_SECP_PAYLOAD,
  DIGEST,
  EXTERNAL_WALLET,
  NOW,
  RECIPIENT,
  REQUEST_EXPIRY,
  SANDBOX,
  SMART_WALLET,
  SUB_ID,
  SUB_WALLET,
  USDC,
  VECTORS,
  messagePayload,
  operation,
  payload,
  prepared,
  subAccount,
  submission,
  swapQuote,
  verifier,
  walletFunding,
} from './fixtures.ts';

const TERMS: DebitTerms = { token: 'USDC', amount: '5', address: RECIPIENT, from: SMART_WALLET };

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

function debit(signing: SigningPayload, terms: Partial<DebitTerms> = {}, contract = submission()) {
  return verifier().debit(signing, contract, { ...TERMS, ...terms }, REQUEST_EXPIRY);
}

function field(signing: SigningPayload, terms: Partial<DebitTerms> = {}): unknown {
  const refused = refusal(() => debit(signing, terms));
  assert.equal(refused.code, 'operation_mismatch');
  return refused.details.field;
}

function vector(name: 'main' | 'sub' | 'mixed' | 'coOwner'): SigningPayload {
  return VECTORS[name] as unknown as SigningPayload;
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

    const fresh = AuthorizationPayload.secp256k1(AuthorizationPayload.decode(VECTORS.main.payload));
    assert.equal(fresh.expiresAt, VECTORS.requestExpiry);
    assert.equal(fresh.request.body.params.hash, VECTORS.main.userOperation.userOperationHash);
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

describe('UserOperation', () => {
  const cases = [VECTORS.main, VECTORS.sub, VECTORS.mixed, VECTORS.coOwner].map((entry) => entry.userOperation as unknown as PreparedUserOperation);

  it('hashes an operation to the hash the backend computes for it', () => {
    for (const prepared of cases) assert.equal(UserOperation.hash(prepared.operation, prepared.entryPoint, VECTORS.chainId), prepared.userOperationHash);
    assert.notEqual(UserOperation.hash(cases[0]!.operation, cases[0]!.entryPoint, 8453), cases[0]!.userOperationHash);
  });

  it('decodes and re-encodes executeBatch as the backend encodes it', () => {
    for (const prepared of cases) {
      const callData = Buffer.from(prepared.operation.callData.slice(2), 'hex');
      assert.ok(UserOperation.batch(UserOperation.calls(callData)).equals(callData));
    }
  });

  it('reads the one transfer of a funding operation', () => {
    const [call] = UserOperation.calls(Buffer.from(cases[0]!.operation.callData.slice(2), 'hex'));
    assert.deepEqual(UserOperation.transfer(call!), {
      token: VECTORS.token.toLowerCase(),
      to: VECTORS.recipient.toLowerCase(),
      amount: BigInt(VECTORS.amountAtomic),
    });
  });

  it('refuses callData that is not one canonical executeBatch', () => {
    const callData = Buffer.from(cases[0]!.operation.callData.slice(2), 'hex');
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

describe('IntentVerifier.approval', () => {
  it('accepts the approval for this environment that expires no later than the expiry sent', () => {
    const decoded = verifier().approval(prepared(operation()), REQUEST_EXPIRY);
    assert.equal(decoded.expiresAt, REQUEST_EXPIRY);
    verifier().approval(prepared(operation(), { expiry: REQUEST_EXPIRY - 60_000 }), REQUEST_EXPIRY);
  });

  it('refuses another environment, a later expiry, a stale approval and a wrong expiresAt', () => {
    refuses('wrong_environment', () => verifier().approval(prepared(operation(), { appId: 'cmnueil3100ix0djpyc86514h' }), REQUEST_EXPIRY));
    refuses('expiry_mismatch', () => verifier().approval(prepared(operation(), { expiry: REQUEST_EXPIRY + 1 }), REQUEST_EXPIRY));
    refuses('approval_expired', () => verifier(REQUEST_EXPIRY + 1).approval(prepared(operation()), REQUEST_EXPIRY));
    refuses('approval_window', () => verifier(NOW - 120_000).approval(prepared(operation()), REQUEST_EXPIRY));
    refuses('expiry_mismatch', () => verifier().approval({ ...prepared(operation()), expiresAt: new Date(NOW).toISOString() }, REQUEST_EXPIRY));
    refuses('payload_unreadable', () => verifier().approval({ outcome: 'proposal' } as unknown as SigningPayload, REQUEST_EXPIRY));
  });
});

describe('IntentVerifier.debit', () => {
  it('accepts operations the backend built, from the main wallet and from a sub account it deploys', () => {
    debit(vector('main'));
    debit(vector('sub'), { from: SUB_WALLET });
  });

  it('refuses an operation the backend built that does more than one transfer, or runs through a co-owner', () => {
    assert.equal(field(vector('mixed')), 'calls');
    assert.equal(field(vector('coOwner')), 'coOwner');
  });

  it('binds the transfer to the deposit address of the submitted quote, the recipient answered and the expected address', () => {
    assert.equal(refusal(() => debit(vector('main'), {}, submission({ depositAddress: EXTERNAL_WALLET }))).details.field, 'recipient');
    assert.equal(refusal(() => debit(prepared(operation(), { recipient: EXTERNAL_WALLET }))).details.field, 'recipient');
    assert.equal(refusal(() => debit(vector('main'), { address: EXTERNAL_WALLET })).code, 'debit_mismatch');
    assert.equal(refusal(() => debit(vector('main'), {}, submission({ depositAddress: null }))).code, 'debit_mismatch');
    assert.equal(field(prepared(operation({ to: EXTERNAL_WALLET }))), 'recipient');
    debit(prepared(operation(), { recipient: null }));
  });

  it('refuses another token, amount, sender or mode', () => {
    assert.equal(refusal(() => debit(vector('main'), {}, submission({ depositToken: 'EURC' }))).code, 'debit_mismatch');
    assert.equal(field(vector('main'), { amount: '5.01' }), 'amount');
    assert.equal(refusal(() => debit(vector('main'), { token: 'EURC' }, submission({ depositToken: null }))).details.field, 'token');
    assert.equal(field(vector('main'), { from: SUB_WALLET }), 'sender');
    assert.equal(field(prepared(operation({ token: TERMS.address }))), 'token');
    assert.equal(refusal(() => debit(vector('main'), {}, submission({ mode: 'transaction' }))).code, 'debit_mismatch');
    assert.equal(refusal(() => debit(vector('main'), { amount: '0' })).code, 'debit_mismatch');
  });

  it('refuses an approval that signs another hash, or an operation for another chain or entry point', () => {
    assert.equal(field(prepared(operation(), { hash: `0x${'12'.repeat(32)}` })), 'hash');
    assert.equal(field(prepared(operation({ chainId: 8453 }))), 'chainId');
    assert.equal(field(prepared(operation({ entryPoint: `0x${'99'.repeat(20)}` }))), 'entryPoint');
    const tampered = { ...operation(), userOperationHash: `0x${'34'.repeat(32)}` as Hex };
    assert.equal(field(prepared(tampered, { hash: operation().userOperationHash })), 'userOperationHash');
    assert.equal(field(prepared(null)), 'operation');
  });

  it('refuses an operation that does anything besides the one transfer', () => {
    const transfer = UserOperation.transferCall({ token: USDC, to: RECIPIENT, amount: 5_000_000n });
    assert.equal(field(prepared(operation({ calls: [transfer, transfer] }))), 'calls');
    assert.equal(field(prepared(operation({ calls: [{ ...transfer, value: 1n }] }))), 'value');
    assert.equal(field(prepared(operation({ calls: [{ ...transfer, data: Buffer.concat([transfer.data, Buffer.alloc(32)]) }] }))), 'call');
  });

  it('refuses a deployment through anything but the known factory, and malformed fields', () => {
    const initCode = VECTORS.sub.userOperation.operation.initCode as Hex;
    debit(prepared(operation({ from: SUB_WALLET, operation: { initCode } })), { from: SUB_WALLET });
    assert.equal(field(prepared(operation({ operation: { initCode: `0x${'99'.repeat(20)}${initCode.slice(42)}` } }))), 'initCode');
    assert.equal(field(prepared(operation({ operation: { initCode: `${initCode.slice(0, 42)}deadbeef` as Hex } }))), 'initCode');
    assert.equal(field(prepared({ ...operation(), operation: { ...operation().operation, nonce: '12' as Hex } })), 'nonce');
    assert.equal(field(prepared({ ...operation(), operation: { ...operation().operation, sender: '0x12' } })), 'sender');
  });

  it('refuses a funding approval that also carries a message to sign', () => {
    refuses('authorization_kind', () => debit({ ...vector('main'), text: 'hello' }));
  });
});

describe('IntentVerifier.message', () => {
  const signedMessage = submission({ mode: 'message_signature', digest: DIGEST, depositAddress: null });

  it('matches the backend replay-safe wrap', () => {
    assert.equal(IntentVerifier.replaySafeHash(SMART_WALLET, SANDBOX.chainId, DIGEST), VECTORS.replaySafeHash);
    verifier().message(VECTORS.message as unknown as SigningPayload, signedMessage, SMART_WALLET, REQUEST_EXPIRY);
  });

  it('refuses the raw digest, another wallet, another digest and an order that needs an allowance', () => {
    const check = (signing: SigningPayload, contract = signedMessage, wallet: Hex = SMART_WALLET) =>
      verifier().message(signing, contract, wallet, REQUEST_EXPIRY);
    refuses('intent_mismatch', () => check({ ...messagePayload(), payload: payload({ hash: DIGEST }) }));
    refuses('intent_mismatch', () => check(messagePayload({ wallet: SUB_WALLET })));
    refuses('intent_mismatch', () => check(messagePayload({ digest: `0x${'52'.repeat(32)}` })));
    refuses('intent_mismatch', () => check(messagePayload(), submission({ mode: 'deposit_address' })));
    const allowance = submission({ mode: 'order_signature', digest: DIGEST });
    allowance.executionContract!.approval = {
      token: 'USDC',
      spender: RECIPIENT,
      amount: '5000000',
      transaction: { chainId: 84532, to: USDC, data: '0x', value: '0', gasLimit: null },
    };
    refuses('unsupported_mode', () => check(messagePayload(), allowance));
    refuses('authorization_kind', () => check({ ...messagePayload(), userOperation: operation() }));
  });
});

describe('IntentVerifier.walletFunding', () => {
  const expected = { from: EXTERNAL_WALLET };

  it('accepts the transfer the external account was asked to send, on Base or another network of the environment', () => {
    verifier().walletFunding(walletFunding(), { ...expected, amount: '250.00' });
    verifier().walletFunding(walletFunding({ chainId: 421614, tokenAddress: '0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d', network: 'arb' }), expected);
  });

  it('refuses another sender, token contract, network, amount, or a stale instruction', () => {
    const field = (funding: ReturnType<typeof walletFunding>, more = {}) => {
      const refused = refusal(() => verifier().walletFunding(funding, { ...expected, ...more }));
      assert.equal(refused.code, 'transfer_mismatch');
      return refused.details.field;
    };
    assert.equal(field(walletFunding({ fromAddress: SMART_WALLET })), 'fromAddress');
    assert.equal(field(walletFunding({ tokenAddress: RECIPIENT })), 'tokenAddress');
    assert.equal(field(walletFunding({ chainId: 8453 })), 'chainId');
    assert.equal(field(walletFunding({ toAddress: EXTERNAL_WALLET })), 'toAddress');
    assert.equal(field(walletFunding({ amountAtomic: '250000001' })), 'amountAtomic');
    assert.equal(field(walletFunding(), { amount: '249' }), 'amount');
    assert.equal(field(walletFunding({ expiresAt: new Date(NOW - 1).toISOString() })), 'expiresAt');
    refuses('transfer_mismatch', () => verifier().walletFunding(null, expected));
  });
});

describe('IntentVerifier.subAccount and move', () => {
  it('accepts the sub account that was asked for, and refuses anything else', () => {
    assert.equal(verifier().subAccount(subAccount(), SUB_ID).address, SUB_WALLET);
    refuses('account_mismatch', () => verifier().subAccount(subAccount({ account: 'external/USDC' }), SUB_ID));
    refuses('account_mismatch', () => verifier().subAccount(subAccount(), 'other'));
    refuses('account_mismatch', () => verifier().subAccount(subAccount({ address: null }), SUB_ID));
    refuses('account_mismatch', () => verifier().subAccount(null, SUB_ID));
  });

  it('accepts a move one for one without a fee, and refuses one that converts, shrinks or charges', () => {
    verifier().move(swapQuote());
    refuses('account_mismatch', () => verifier().move(swapQuote({ toCurrency: 'EURC' })));
    refuses('account_mismatch', () => verifier().move(swapQuote({ toAmount: 4.99 })));
    refuses('account_mismatch', () => verifier().move(swapQuote({ feeAmount: 0.01 })));
  });

  it('checks the quote when asked', () => {
    verifier().quote(swapQuote(), { fromAmount: '5.00', minToAmount: 4, maxFeeAmount: 0 });
    refuses('quote_mismatch', () => verifier().quote(swapQuote(), { toCurrency: 'EURC' }));
    refuses('quote_mismatch', () => verifier().quote(swapQuote(), { minToAmount: 6 }));
    refuses('quote_mismatch', () => verifier().quote(swapQuote({ feeAmount: 1 }), { maxFeeAmount: '0.5' }));
  });
});
