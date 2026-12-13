import { keccak_256 } from '@noble/hashes/sha3.js';

import { Decimal, HexCheck } from './encoding.ts';
import { SIGNING_WINDOW_MS, TOKENS, WALLET_CHAINS, type Environment } from './environment.ts';
import type {
  DebitTerms,
  ExpectedQuote,
  ExpectedTransfer,
  Hex as HexString,
  Quote,
  SecpSignRpc,
  SigningPayload,
  SubAccount,
  Submission,
  SwapQuote,
  UserAccount,
  WalletFunding,
} from './intents.ts';
import { UserOperation } from './operation.ts';
import { AuthorizationPayload, IntentRefused, type DecodedAuthorization } from './payload.ts';

export interface VerifierOptions {
  environment: Environment;
  now?: () => number;
  clockSkewMs?: number;
}

export class IntentVerifier {
  static readonly EXPIRY_TOLERANCE_MS = 1_000;
  static readonly MESSAGE_MODES = new Set(['message_signature', 'order_signature']);

  readonly environment: Environment;
  readonly #now: () => number;
  readonly #skew: number;

  constructor(options: VerifierOptions) {
    this.environment = options.environment;
    this.#now = options.now ?? Date.now;
    this.#skew = options.clockSkewMs ?? 5_000;
  }

  static replaySafeHash(account: HexString, chainId: number, digest: HexString): HexString {
    if (!HexCheck.isAddress(account) || !HexCheck.isHash(digest)) throw new TypeError('replaySafeHash takes an address and a 32-byte digest');
    const word = (value: bigint) => Buffer.from(value.toString(16).padStart(64, '0'), 'hex');
    const keccak = (...parts: Uint8Array[]) => Buffer.from(keccak_256(Buffer.concat(parts)));
    const text = (value: string) => keccak(Buffer.from(value, 'utf8'));
    const domain = keccak(
      text('EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)'),
      text('Coinbase Smart Wallet'),
      text('1'),
      word(BigInt(chainId)),
      word(BigInt(account)),
    );
    const message = keccak(text('CoinbaseSmartWalletMessage(bytes32 hash)'), Buffer.from(digest.slice(2), 'hex'));
    return `0x${keccak(Buffer.from([0x19, 0x01]), domain, message).toString('hex')}`;
  }

  approval(prepared: SigningPayload | null | undefined, requestExpiry: number): DecodedAuthorization<SecpSignRpc> {
    if (prepared?.outcome !== 'payload' || !prepared.payload) throw new IntentRefused('payload_unreadable', 'The response carries no approval to sign.');
    const decoded = AuthorizationPayload.secp256k1(AuthorizationPayload.decode(prepared.payload));
    if (decoded.appId !== this.environment.privyAppId) {
      throw new IntentRefused('wrong_environment', `The approval is bound to Privy app ${decoded.appId}, not ${this.environment.name}.`, {
        appId: decoded.appId,
      });
    }
    if (decoded.expiresAt > requestExpiry) {
      throw new IntentRefused('expiry_mismatch', 'The approval stays open longer than the request expiry that was sent.', {
        signed: decoded.expiresAt,
        sent: requestExpiry,
      });
    }
    if (prepared.expiresAt != null) {
      const declared = Date.parse(prepared.expiresAt);
      if (!Number.isFinite(declared) || Math.abs(declared - decoded.expiresAt) > IntentVerifier.EXPIRY_TOLERANCE_MS) {
        throw new IntentRefused('expiry_mismatch', 'The signed request expiry differs from expiresAt.', {
          signed: decoded.expiresAt,
          declared: prepared.expiresAt,
        });
      }
    }
    const now = this.#now();
    if (decoded.expiresAt <= now) throw new IntentRefused('approval_expired', 'The approval has already expired.', { expiresAt: decoded.expiresAt, now });
    if (decoded.expiresAt - now > SIGNING_WINDOW_MS + this.#skew) {
      throw new IntentRefused('approval_window', `The approval stays open longer than ${SIGNING_WINDOW_MS / 1000}s.`, { expiresAt: decoded.expiresAt, now });
    }
    return decoded;
  }

  debit(prepared: SigningPayload, submission: Submission, terms: DebitTerms, requestExpiry: number): DecodedAuthorization<SecpSignRpc> {
    const decoded = this.approval(prepared, requestExpiry);
    const mismatch = (field: string, actual: unknown, wanted: unknown) =>
      new IntentRefused('debit_mismatch', `${field} is ${String(actual)}, expected ${String(wanted)}.`, { field, actual, expected: wanted });

    const contract = submission.executionContract;
    if (contract?.mode !== 'deposit_address') throw mismatch('executionContract.mode', contract?.mode, 'deposit_address');
    if (prepared.message || prepared.text || prepared.kernelOperation || prepared.signerUpdate) {
      throw new IntentRefused('authorization_kind', 'A funding approval also carries a message, a text or another operation to sign.');
    }
    const deposit = contract.depositAddress;
    if (!HexCheck.isAddress(deposit)) throw mismatch('executionContract.depositAddress', deposit, 'a 20-byte address');
    if (contract.depositToken != null && contract.depositToken !== terms.token)
      throw mismatch('executionContract.depositToken', contract.depositToken, terms.token);
    if (prepared.recipient != null && !HexCheck.same(prepared.recipient, deposit)) throw mismatch('recipient', prepared.recipient, deposit);
    if (!HexCheck.isAddress(terms.address) || !HexCheck.same(terms.address, deposit))
      throw mismatch('executionContract.depositAddress', deposit, terms.address);
    if (!HexCheck.isAddress(terms.from)) throw mismatch('from', terms.from, 'a 20-byte address');

    const token = TOKENS[terms.token];
    const contractAddress = token?.addresses[this.environment.chainId];
    if (!token || !contractAddress) throw mismatch('token', terms.token, `a token with a contract on chain ${this.environment.chainId}`);
    let amount: bigint;
    try {
      amount = Decimal.toUnits(terms.amount, token.decimals);
    } catch {
      throw mismatch('amount', terms.amount, `a decimal amount with at most ${token.decimals} decimals`);
    }
    if (amount <= 0n) throw mismatch('amount', terms.amount, 'a positive amount');

    UserOperation.verify(prepared.userOperation, {
      signedHash: decoded.request.body.params.hash,
      chainId: this.environment.chainId,
      source: terms.from,
      token: contractAddress,
      to: deposit,
      amount,
    });
    return decoded;
  }

  message(prepared: SigningPayload, submission: Submission, smartWallet: HexString, requestExpiry: number): DecodedAuthorization<SecpSignRpc> {
    const decoded = this.approval(prepared, requestExpiry);
    const refuse = (message: string, details: Record<string, unknown> = {}) => new IntentRefused('intent_mismatch', message, details);
    const contract = submission.executionContract;
    if (!contract || !IntentVerifier.MESSAGE_MODES.has(contract.mode))
      throw refuse(`The quote is executed by ${String(contract?.mode)}, not by a signed message.`);
    if (contract.approval != null) {
      throw new IntentRefused('unsupported_mode', 'The order first grants a token allowance, and the SDK does not sign allowances it cannot check.');
    }
    if (prepared.userOperation || prepared.text || prepared.kernelOperation || prepared.signerUpdate) {
      throw new IntentRefused('authorization_kind', 'A message approval also carries an operation or a text to sign.');
    }
    const message = prepared.message;
    const digest = contract.typedData?.digest;
    if (!message || !HexCheck.isHash(message.digest)) throw refuse('The approval carries no 32-byte message digest.');
    if (!HexCheck.isHash(digest) || !HexCheck.same(message.digest, digest)) {
      throw refuse('The approval signs another digest than the typed data of the submitted quote.', { signed: message.digest, quoted: digest });
    }
    if (message.coOwner != null) throw refuse('The message is signed through a co-owner wallet; a signing key signs only for its own account.');
    if (!HexCheck.isAddress(smartWallet)) throw refuse('The expected smart wallet is not an address.');
    const signed = decoded.request.body.params.hash;
    if (HexCheck.same(signed, message.digest)) throw refuse('The approval signs the raw digest instead of its smart-wallet replay-safe wrap.');
    const wrapped = IntentVerifier.replaySafeHash(smartWallet, this.environment.chainId, message.digest);
    if (!HexCheck.same(signed, wrapped) || !HexCheck.same(message.replaySafeHash, wrapped)) {
      throw refuse('The approval signs something other than the quote digest for this smart wallet.', { signed, expected: wrapped, smartWallet });
    }
    return decoded;
  }

  walletFunding(funding: WalletFunding | null | undefined, expected: ExpectedTransfer): WalletFunding {
    if (!funding) throw new IntentRefused('transfer_mismatch', 'The payout is funded by a wallet transfer, and the response does not describe it.');
    const mismatch = (field: string, actual: unknown, wanted: unknown) =>
      new IntentRefused('transfer_mismatch', `walletFunding.${field} is ${String(actual)}, expected ${String(wanted)}.`, { field, actual, expected: wanted });

    const chains = Object.values(WALLET_CHAINS[this.environment.name]);
    if (funding.chainId == null || !chains.includes(funding.chainId)) throw mismatch('chainId', funding.chainId, `one of ${chains.join(', ')}`);
    const symbol = expected.token ?? 'USDC';
    if (funding.token !== symbol) throw mismatch('token', funding.token, symbol);
    const token = TOKENS[funding.token];
    const contract = token?.addresses[funding.chainId];
    if (!token || !contract) throw mismatch('token', funding.token, `a token with a known contract on chain ${funding.chainId}`);
    if (!HexCheck.isAddress(funding.tokenAddress) || !HexCheck.same(funding.tokenAddress, contract))
      throw mismatch('tokenAddress', funding.tokenAddress, contract);
    if (!HexCheck.isAddress(expected.from)) throw mismatch('fromAddress', funding.fromAddress, 'a 20-byte expected address');
    if (!HexCheck.isAddress(funding.fromAddress) || !HexCheck.same(funding.fromAddress, expected.from))
      throw mismatch('fromAddress', funding.fromAddress, expected.from);
    if (!HexCheck.isAddress(funding.toAddress) || HexCheck.same(funding.toAddress, funding.fromAddress) || HexCheck.same(funding.toAddress, contract)) {
      throw mismatch('toAddress', funding.toAddress, 'an address other than the source account and the token contract');
    }
    if (!/^\d+$/.test(funding.amountAtomic)) throw mismatch('amountAtomic', funding.amountAtomic, 'an integer');
    const atomic = BigInt(funding.amountAtomic);
    let described: bigint;
    try {
      described = Decimal.toUnits(funding.amount, token.decimals);
    } catch {
      throw mismatch('amount', funding.amount, 'a decimal amount');
    }
    if (described !== atomic) throw mismatch('amountAtomic', funding.amountAtomic, `${described} (amount ${funding.amount})`);
    if (atomic <= 0n) throw mismatch('amount', funding.amount, 'a positive amount');
    if (expected.amount !== undefined) {
      let wanted: bigint;
      try {
        wanted = Decimal.toUnits(expected.amount, token.decimals);
      } catch {
        throw mismatch('amount', funding.amount, expected.amount);
      }
      if (atomic !== wanted) throw mismatch('amount', funding.amount, expected.amount);
    }
    const expiresAt = Date.parse(funding.expiresAt);
    if (!Number.isFinite(expiresAt) || expiresAt <= this.#now()) throw mismatch('expiresAt', funding.expiresAt, 'a moment in the future');
    return funding;
  }

  subAccount(account: UserAccount | null | undefined, accountId: string): SubAccount {
    const refuse = (field: string, actual: unknown, wanted: unknown) =>
      new IntentRefused('account_mismatch', `account.${field} is ${String(actual)}, expected ${String(wanted)}.`, { field, actual, expected: wanted });

    if (account?.id !== accountId) throw refuse('id', account?.id, accountId);
    if (account.account !== 'sub/USDC' && account.account !== 'sub/RD') throw refuse('account', account.account, 'sub/USDC or sub/RD');
    if (account.chain != null && account.chain !== 'base') throw refuse('chain', account.chain, 'base');
    if (!HexCheck.isAddress(account.address)) throw refuse('address', account.address, 'a 20-byte address');
    if (account.isActive === false) throw refuse('isActive', account.isActive, true);
    return account as SubAccount;
  }

  move(quote: SwapQuote): SwapQuote {
    const refuse = (field: string, actual: unknown, wanted: unknown) =>
      new IntentRefused('account_mismatch', `quote.${field} is ${String(actual)}, expected ${String(wanted)}.`, { field, actual, expected: wanted });
    this.quote(quote, {});
    if (quote.toCurrency !== quote.fromCurrency) throw refuse('toCurrency', quote.toCurrency, quote.fromCurrency);
    if (!Decimal.equal(quote.toAmount, quote.fromAmount)) throw refuse('toAmount', quote.toAmount, quote.fromAmount);
    if (quote.feeAmount != null && !Decimal.equal(quote.feeAmount, 0)) throw refuse('feeAmount', quote.feeAmount, 0);
    return quote;
  }

  quote<Q extends Quote>(quote: Q | null | undefined, expected: ExpectedQuote): Q {
    if (!quote?.quoteId) throw new IntentRefused('quote_mismatch', 'The response carries no quote to check.');
    const refuse = (field: string, actual: unknown, wanted: unknown) =>
      new IntentRefused('quote_mismatch', `quote.${field} is ${String(actual)}, expected ${String(wanted)}.`, { field, actual, expected: wanted });

    if (expected.fromCurrency && quote.fromCurrency !== expected.fromCurrency) throw refuse('fromCurrency', quote.fromCurrency, expected.fromCurrency);
    if (expected.toCurrency && quote.toCurrency !== expected.toCurrency) throw refuse('toCurrency', quote.toCurrency, expected.toCurrency);
    if (expected.fromAmount !== undefined && !Decimal.equal(quote.fromAmount, expected.fromAmount))
      throw refuse('fromAmount', quote.fromAmount, expected.fromAmount);
    if (expected.toAmount !== undefined && !Decimal.equal(quote.toAmount, expected.toAmount)) throw refuse('toAmount', quote.toAmount, expected.toAmount);
    if (expected.minToAmount !== undefined && Decimal.compare(quote.toAmount, expected.minToAmount) < 0) {
      throw refuse('toAmount', quote.toAmount, `at least ${expected.minToAmount}`);
    }
    if (expected.maxFeeAmount !== undefined && quote.feeAmount != null && Decimal.compare(quote.feeAmount, expected.maxFeeAmount) > 0) {
      throw refuse('feeAmount', quote.feeAmount, `at most ${expected.maxFeeAmount}`);
    }
    return quote;
  }
}
