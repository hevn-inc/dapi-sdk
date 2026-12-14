import { readFileSync } from 'node:fs';

import {
  CanonicalJson,
  ENTRY_POINT_V06,
  ENVIRONMENTS,
  IntentVerifier,
  TOKENS,
  UserOperation,
  type BatchCall,
  type Hex,
  type PayoutQuote,
  type PayoutSubmission,
  type PreparedUserOperation,
  type SigningPayload,
  type SwapQuote,
  type UserAccount,
  type UserOperationRpc,
  type WalletFunding,
} from '../src/index.ts';

export const VECTORS: typeof import('./vectors/signing-payloads.json') = JSON.parse(
  readFileSync(new URL('./vectors/signing-payloads.json', import.meta.url), 'utf8'),
);

export const SANDBOX = ENVIRONMENTS.sandbox;
export const REQUEST_EXPIRY = VECTORS.requestExpiry;
export const NOW = REQUEST_EXPIRY - 240_000;
export const WALLET_ID = 'abc123xyz';
export const SMART_WALLET = VECTORS.mainWallet as Hex;
export const SUB_WALLET = VECTORS.subWallet as Hex;
export const SECOND_SUB_WALLET = '0x5555555555555555555555555555555555555555' as const;
export const RECIPIENT = VECTORS.recipient as Hex;
export const EXTERNAL_WALLET = '0x7777777777777777777777777777777777777777' as const;
export const DIGEST = VECTORS.digest as Hex;
export const QUOTE_ID = '9d1e7c40-2b6f-4a38-b0d5-71c4e8a2f093';
export const CONTACT_ID = '6b1e0c55-1f6a-4c1e-9a52-3e8d2f4b7a10';
export const SUB_ID = '5b1c3e0a-9d44-4c1f-8e07-2f6a1d9b7c35';
export const SECOND_SUB_ID = '6c2d4f1b-0e55-4d2a-9f18-3a7b2e0c8d46';
export const EXTERNAL_ID = '9f2c1ab8-4d7e-4f1f-a3c6-5b0e7d9a2c41';
export const USDC = TOKENS.USDC!.addresses[SANDBOX.chainId]!;

export const BACKEND_SECP_PAYLOAD =
  'eyJib2R5Ijp7Im1ldGhvZCI6InNlY3AyNTZrMV9zaWduIiwicGFyYW1zIjp7Imhhc2giOiIweGFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWIifX0sImhlYWRlcnMiOnsicHJpdnktYXBwLWlkIjoiY211NGRpdmNxMDAwejBianNyNWM3a2czNSIsInByaXZ5LXJlcXVlc3QtZXhwaXJ5IjoiMTc3MzY3OTUzMTAwMCJ9LCJtZXRob2QiOiJQT1NUIiwidXJsIjoiaHR0cHM6Ly9hcGkucHJpdnkuaW8vdjEvd2FsbGV0cy9hYmMxMjN4eXovcnBjIiwidmVyc2lvbiI6MX0=';
export const BACKEND_PERSONAL_PAYLOAD =
  'eyJib2R5Ijp7Im1ldGhvZCI6InBlcnNvbmFsX3NpZ24iLCJwYXJhbXMiOnsiZW5jb2RpbmciOiJ1dGYtOCIsIm1lc3NhZ2UiOiJJIGFtIHRoZSBvd25lciBvZiBqw7xyZ2VuQGV4w6RtcGxlLmNvbSA0Mlx0XCJ4XCIifX0sImhlYWRlcnMiOnsicHJpdnktYXBwLWlkIjoiY211NGRpdmNxMDAwejBianNyNWM3a2czNSIsInByaXZ5LWlkZW1wb3RlbmN5LWtleSI6ImRldmVsb3Blci1rZXktbG9naW46MDBmZjo0MiIsInByaXZ5LXJlcXVlc3QtZXhwaXJ5IjoiMTc3MzY3OTUzMTAwMCJ9LCJtZXRob2QiOiJQT1NUIiwidXJsIjoiaHR0cHM6Ly9hcGkucHJpdnkuaW8vdjEvd2FsbGV0cy9hYmMxMjN4eXovcnBjIiwidmVyc2lvbiI6MX0=';

export interface PayloadParts {
  hash?: string;
  message?: string;
  expiry?: number;
  appId?: string;
  url?: string;
  idempotencyKey?: string;
  extra?: Record<string, unknown>;
}

export function payload(parts: PayloadParts = {}): string {
  const body =
    parts.message !== undefined
      ? { method: 'personal_sign', params: { message: parts.message, encoding: 'utf-8' } }
      : { method: 'secp256k1_sign', params: { hash: parts.hash ?? VECTORS.main.userOperation.userOperationHash } };
  const headers: Record<string, string> = {
    'privy-app-id': parts.appId ?? SANDBOX.privyAppId,
    'privy-request-expiry': String(parts.expiry ?? REQUEST_EXPIRY),
  };
  if (parts.idempotencyKey) headers['privy-idempotency-key'] = parts.idempotencyKey;
  const document = { version: 1, method: 'POST', url: parts.url ?? `https://api.privy.io/v1/wallets/${WALLET_ID}/rpc`, headers, body, ...parts.extra };
  return CanonicalJson.bytes(document).toString('base64');
}

export interface OperationParts {
  from?: Hex;
  to?: Hex;
  token?: Hex;
  amountAtomic?: bigint;
  calls?: BatchCall[];
  operation?: Partial<UserOperationRpc>;
  entryPoint?: Hex;
  chainId?: number;
  coOwner?: PreparedUserOperation['coOwner'];
}

export function operation(parts: OperationParts = {}): PreparedUserOperation {
  const calls = parts.calls ?? [
    UserOperation.transferCall({ token: parts.token ?? USDC, to: parts.to ?? RECIPIENT, amount: parts.amountAtomic ?? 5_000_000n }),
  ];
  const op: UserOperationRpc = {
    sender: parts.from ?? SMART_WALLET,
    nonce: '0xabcdef0000000000000000',
    initCode: '0x',
    callData: `0x${UserOperation.batch(calls).toString('hex')}`,
    callGasLimit: '0x30d40',
    verificationGasLimit: '0x927c0',
    preVerificationGas: '0xc350',
    maxFeePerGas: '0x59682f00',
    maxPriorityFeePerGas: '0xf4240',
    paymasterAndData: '0x',
    signature: '0x',
    ...parts.operation,
  };
  const entryPoint = parts.entryPoint ?? ENTRY_POINT_V06;
  return {
    operation: op,
    entryPoint,
    chainId: parts.chainId ?? SANDBOX.chainId,
    ownerIndex: 0,
    userOperationHash: UserOperation.hash(op, entryPoint, parts.chainId ?? SANDBOX.chainId),
    coOwner: parts.coOwner ?? null,
    walletIndex: 0,
  };
}

export function prepared(userOperation: PreparedUserOperation | null, parts: PayloadParts & { recipient?: Hex | null } = {}): SigningPayload {
  const expiry = parts.expiry ?? REQUEST_EXPIRY;
  return {
    outcome: 'payload',
    approvalId: '3f1d2c9e-8b7a-4c5d-9e0f-1a2b3c4d5e6f',
    payload: payload({ hash: userOperation?.userOperationHash, ...parts, expiry }),
    userOperation,
    message: null,
    text: null,
    kernelOperation: null,
    signerUpdate: null,
    recipient: parts.recipient === undefined ? RECIPIENT : parts.recipient,
    expiresAt: new Date(expiry).toISOString(),
  };
}

export function messagePayload(parts: PayloadParts & { digest?: Hex; wallet?: Hex } = {}): SigningPayload {
  const digest = parts.digest ?? DIGEST;
  const wrapped = IntentVerifier.replaySafeHash(parts.wallet ?? SMART_WALLET, SANDBOX.chainId, digest);
  return {
    ...prepared(null, { hash: wrapped, ...parts }),
    recipient: null,
    message: { digest, replaySafeHash: wrapped, ownerIndex: 0, typedData: { primaryType: 'Order' }, coOwner: null },
  };
}

export function submission(
  parts: { depositAddress?: string | null; depositToken?: string | null; mode?: string; digest?: Hex; walletFunding?: WalletFunding } = {},
): PayoutSubmission {
  return {
    status: 'pending',
    executionContract: {
      mode: (parts.mode ?? 'deposit_address') as 'deposit_address',
      depositAddress: parts.depositAddress === undefined ? RECIPIENT : parts.depositAddress,
      depositMemo: null,
      depositAmount: '5',
      depositToken: parts.depositToken === undefined ? 'USDC' : parts.depositToken,
      approval: null,
      transaction: null,
      typedData: parts.digest ? { domain: {}, types: {}, primaryType: 'Order', message: {}, digest: parts.digest, signingScheme: 'eip1271' } : null,
      requiresExecution: false,
    },
    walletFunding: parts.walletFunding ?? null,
  };
}

export function payoutQuote(parts: Partial<PayoutQuote> = {}): PayoutQuote {
  return {
    quoteId: QUOTE_ID,
    paymentChannel: 'onchain',
    fromAmount: 5,
    fromCurrency: 'USDC',
    toAmount: 5,
    toCurrency: 'USDC',
    minToAmount: null,
    feeAmount: 0,
    feeCurrency: 'USDC',
    rate: 1,
    expiresAt: new Date(NOW + 120_000).toISOString(),
    contactId: CONTACT_ID,
    depositAddress: RECIPIENT,
    depositToken: 'USDC',
    recipientAddress: RECIPIENT,
    paymentReference: null,
    ...parts,
  };
}

export function swapQuote(parts: Partial<SwapQuote> = {}): SwapQuote {
  return {
    quoteId: 'swq_1',
    fromAmount: 5,
    fromCurrency: 'USDC',
    toAmount: 5,
    toCurrency: 'USDC',
    minToAmount: null,
    feeAmount: 0,
    feeCurrency: 'USDC',
    rate: 1,
    expiresAt: new Date(NOW + 120_000).toISOString(),
    solver: 'internal',
    estimated: false,
    allQuotes: [],
    ...parts,
  };
}

export function subAccount(parts: Partial<UserAccount> = {}): UserAccount {
  return {
    id: SUB_ID,
    userId: 'u1',
    account: 'sub/USDC',
    assetCode: 'USDC',
    balance: 10,
    isActive: true,
    syncedAt: null,
    chain: 'base',
    address: SUB_WALLET,
    label: 'investor-1042',
    ...parts,
  };
}

export function walletFunding(parts: Partial<WalletFunding> = {}): WalletFunding {
  return {
    network: 'base',
    chainId: SANDBOX.chainId,
    token: 'USDC',
    tokenAddress: USDC,
    fromAddress: EXTERNAL_WALLET,
    toAddress: RECIPIENT,
    amount: '250',
    amountAtomic: '250000000',
    expiresAt: new Date(NOW + 86_400_000).toISOString(),
    ...parts,
  };
}

export function verifier(now = NOW): IntentVerifier {
  return new IntentVerifier({ environment: SANDBOX, now: () => now });
}
