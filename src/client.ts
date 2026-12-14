import { randomUUID } from 'node:crypto';

import { HexCheck } from './encoding.ts';
import { environmentFromEnv, REQUEST_EXPIRY_MS, resolveEnvironment, type Environment, type EnvironmentName } from './environment.ts';
import { HevnApiError, Http, saveTo, sleep, type Fetch, type Query, type RequestOptions } from './http.ts';
import type {
  AccountId,
  BankList,
  BankOpenInput,
  BankRequest,
  ChainCatalog,
  Client,
  ClientCreateInput,
  ClientId,
  ClientQuery,
  ConnectSession,
  ConnectSessionInput,
  Contact,
  ContactCapabilities,
  ContactList,
  CursorPage,
  DebitTerms,
  Expectation,
  ExpectedQuote,
  ExpectedTransfer,
  ExternalAccountInput,
  Hex as HexString,
  MoneyAmount,
  PayinQuoteInput,
  PayinStatus,
  PayinSubmission,
  PayoutEstimate,
  PayoutEstimateInput,
  PayoutFunding,
  PayoutInput,
  PayoutQuote,
  PayoutQuoteInput,
  PayoutSubmission,
  PayoutSubmitInput,
  Proposal,
  Quote,
  Rate,
  Receipt,
  SandboxCryptoDepositInput,
  SandboxDepositInput,
  SandboxTransfer,
  SandboxTreasury,
  SecpSignRpc,
  Settlement,
  SigningIntent,
  SigningPayload,
  SigningPrepared,
  SigningSubmitResult,
  SourceAccount,
  SubAccount,
  SubAccountInput,
  Submission,
  SwapQuote,
  SwapQuoteInput,
  TransactionList,
  TransactionQuery,
  TransferRequest,
  TransferRequestInput,
  TransferStatus,
  User,
  UserAccount,
  UserAccountList,
  WalletFunding,
  WalletToken,
} from './intents.ts';
import { ApiKey, type SigningKey } from './key.ts';
import { IntentRefused, type DecodedAuthorization } from './payload.ts';
import { IntentVerifier } from './verify.ts';

export interface HevnOptions {
  apiKey?: ApiKey | string;
  signingKey?: SigningKey;
  account?: string;
  environment?: EnvironmentName | Environment;
  fetch?: Fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  maxRetries?: number;
}

export interface SendOptions {
  proposalId?: string;
  attempts?: number;
  deadlineMs?: number;
}

export interface WalletExpectation {
  transfer: ExpectedTransfer;
  quote?: ExpectedQuote;
}

export interface WalletPayout {
  quote: PayoutQuote;
  submission: PayoutSubmission;
  funding: WalletFunding;
}

export interface HolderPayout {
  quote: PayoutQuote;
  submission: PayoutSubmission;
}

type WriteOptions = Pick<RequestOptions, 'idempotencyKey'>;

export abstract class Api {
  abstract readonly http: Http;
  abstract readonly accountHeader: string | undefined;

  request(method: string, path: string, options: RequestOptions = {}): Promise<Response> {
    return this.http.send(method, path, { account: this.accountHeader, ...options });
  }

  get<T>(path: string, query?: Query): Promise<T> {
    return this.call<T>('GET', path, { query });
  }

  post<T>(path: string, body: unknown = {}, options: Omit<RequestOptions, 'body'> = {}): Promise<T> {
    return this.call<T>('POST', path, { ...options, body });
  }

  put<T>(path: string, body: unknown, options: Omit<RequestOptions, 'body'> = {}): Promise<T> {
    return this.call<T>('PUT', path, { ...options, body });
  }

  patch<T>(path: string, body: unknown, options: Omit<RequestOptions, 'body'> = {}): Promise<T> {
    return this.call<T>('PATCH', path, { ...options, body });
  }

  delete<T>(path: string, options: Omit<RequestOptions, 'body'> = {}): Promise<T> {
    return this.call<T>('DELETE', path, options);
  }

  async call<T>(method: string, path: string, options: RequestOptions = {}): Promise<T> {
    return this.http.json<T>(await this.request(method, path, options));
  }

  async download(path: string, query: Query, into: string): Promise<string> {
    const response = await this.request('GET', path, { query });
    if (!response.ok) await this.http.json(response);
    return saveTo(response, into);
  }
}

export class Hevn extends Api {
  static readonly WALLET_TOKENS: ReadonlySet<string> = new Set(['USDC', 'EURC', 'RD']);
  static readonly ACCOUNT_KEYS: ReadonlySet<string> = new Set(['USDC', 'EURC', 'RD', 'FDIC_USD', 'FDIC_EUR', 'hevn']);
  static readonly FINAL_STATUSES: ReadonlySet<string> = new Set(['confirmed', 'completed', 'failed', 'refunded', 'expired', 'canceled', 'cancelled', 'rfi']);

  static isWalletToken(value: unknown): value is WalletToken {
    return typeof value === 'string' && Hevn.WALLET_TOKENS.has(value);
  }

  static isAccountId(value: unknown): value is AccountId {
    return typeof value === 'string' && value.length > 0 && !Hevn.ACCOUNT_KEYS.has(value);
  }

  static clientId(value: string): ClientId {
    if (!/^cl_[A-Za-z0-9]+$/.test(value)) throw new TypeError(`${value} is not a cl_… client id`);
    return value as ClientId;
  }

  static accountHeader(value: string): string {
    if (/^cl_[A-Za-z0-9]+$/.test(value) || /^[0-9a-fA-F]{8}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{12}$/.test(value)) return value;
    throw new TypeError(`${value} is neither a cl_… client id nor an account UUID`);
  }

  readonly http: Http;
  readonly accountHeader = undefined;
  readonly apiKey: ApiKey;
  readonly signingKey: SigningKey | undefined;
  readonly verifier: IntentVerifier;
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;

  readonly own: OwnAccount;
  readonly connect: Connect;
  readonly clients: Clients;
  readonly catalog: Catalog;

  constructor(options: HevnOptions = {}) {
    super();
    const environment = resolveEnvironment(options.environment ?? environmentFromEnv());
    this.apiKey = options.apiKey === undefined ? ApiKey.fromEnv() : ApiKey.from(options.apiKey);
    this.signingKey = options.signingKey;
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? sleep;
    this.http = new Http(environment, {
      authorization: () => this.apiKey.authorization(),
      fetch: options.fetch,
      maxRetries: options.maxRetries,
      sleep: this.sleep,
    });
    this.verifier = new IntentVerifier({ environment, now: options.now });
    this.own = new OwnAccount(this, options.account === undefined ? undefined : Hevn.accountHeader(options.account));
    this.connect = new Connect(this);
    this.clients = new Clients(this);
    this.catalog = new Catalog(this);
  }

  get environment(): Environment {
    return this.http.environment;
  }

  account(account: string): AccountHandle {
    return new AccountHandle(this, Hevn.accountHeader(account));
  }

  requireSigningKey(details: Record<string, unknown> = {}): SigningKey {
    if (!this.signingKey) {
      throw new IntentRefused(
        'authorization_kind',
        'No signing key was given. Pass signingKey to new Hevn(…), or file a transfer request with approvals.request({ quoteId }).',
        details,
      );
    }
    return this.signingKey;
  }
}

export class Connect {
  readonly hevn: Hevn;

  constructor(hevn: Hevn) {
    this.hevn = hevn;
  }

  session<T = ConnectSession>(input: ConnectSessionInput): Promise<T> {
    return this.hevn.post<T>('/connect/sessions', input);
  }

  link<T = Client>(code: string, options: WriteOptions = {}): Promise<T> {
    return this.hevn.post<T>('/partner/clients/link', { code }, options);
  }

  client(clientId: string): ConnectClient {
    return new ConnectClient(this.hevn, Hevn.clientId(clientId));
  }
}

export class Clients {
  readonly hevn: Hevn;

  constructor(hevn: Hevn) {
    this.hevn = hevn;
  }

  list<T = Client>(query?: ClientQuery): Promise<CursorPage<T>> {
    return this.hevn.get<CursorPage<T>>('/partner/clients', query);
  }

  async *all<T = Client>(query: Omit<ClientQuery, 'cursor'> = {}): AsyncGenerator<T> {
    let cursor: string | undefined;
    do {
      const page = await this.list<T>({ ...query, cursor });
      yield* page.items;
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
  }

  get<T = Client>(clientId: string): Promise<T> {
    return this.hevn.get<T>(`/partner/clients/${encodeURIComponent(Hevn.clientId(clientId))}`);
  }

  create<T = Client>(input: ClientCreateInput, options: WriteOptions = {}): Promise<T> {
    return this.hevn.post<T>('/partner/clients', input, options);
  }

  client(clientId: string): ClientHandle {
    return new ClientHandle(this.hevn, Hevn.clientId(clientId));
  }
}

export abstract class HevnAccount extends Api {
  readonly hevn: Hevn;
  readonly accountHeader: string | undefined;
  readonly kyb = new Kyb(this);
  readonly kyc = new Kyc(this);
  readonly contacts = new Contacts(this);
  readonly banks = new Banks(this);
  readonly payins = new Payins(this);
  readonly transactions = new Transactions(this);
  readonly approvals = new Approvals(this);
  readonly invoices = new Invoices(this);
  readonly escrow = new Escrow(this);
  readonly sandbox = new Sandbox(this);

  constructor(hevn: Hevn, accountHeader: string | undefined) {
    super();
    this.hevn = hevn;
    this.accountHeader = accountHeader;
  }

  get http(): Http {
    return this.hevn.http;
  }

  profile<T = User>(): Promise<T> {
    return this.get<T>('/user');
  }

  update<T = User>(body: Record<string, unknown>): Promise<T> {
    return this.put<T>('/user/kyc', body);
  }

  balance<T = UserAccountList>(): Promise<T> {
    return this.get<T>('/user/accounts', { include: 'wallets' });
  }
}

export class AccountHandle extends HevnAccount {
  readonly accounts: Accounts = new Accounts(this);
  readonly payouts: Payouts = new Payouts(this);
}

export class ClientHandle extends AccountHandle {
  readonly clientId: ClientId;

  constructor(hevn: Hevn, clientId: ClientId) {
    super(hevn, clientId);
    this.clientId = clientId;
  }

  read<T = Client>(): Promise<T> {
    return this.hevn.clients.get<T>(this.clientId);
  }
}

export class ConnectClient extends ClientHandle {
  override readonly payouts = new HolderPayouts(this);
  readonly swaps = new SwapQuotes(this);
}

export class OwnAccount extends HevnAccount {
  readonly accounts = new OwnAccounts(this);
  readonly payouts = new SignedPayouts(this);
  readonly swaps = new Swaps(this);
  readonly signing = new Signing(this);

  async smartWallet(): Promise<HexString> {
    const { wallets } = await this.balance();
    const main = wallets?.find((wallet) => wallet.walletType === 'base-aa-wallet' && HexCheck.isAddress(wallet.accountId));
    if (!main) throw new IntentRefused('account_mismatch', 'The account has no Base smart wallet yet.');
    return main.accountId as HexString;
  }

  async walletOf(account: 'hevn' | SourceAccount | undefined): Promise<HexString> {
    return Hevn.isAccountId(account) ? (await this.accounts.sub(account)).address : this.smartWallet();
  }
}

export class Accounts<Account extends HevnAccount = HevnAccount> {
  readonly account: Account;

  constructor(account: Account) {
    this.account = account;
  }

  async list<T = UserAccount>(): Promise<T[]> {
    return (await this.account.get<{ accounts: T[] }>('/user/accounts')).accounts;
  }

  get<T = UserAccount>(accountId: string): Promise<T> {
    return this.account.get<T>(`/user/accounts/${encodeURIComponent(accountId)}`);
  }

  register<T = UserAccount>(input: ExternalAccountInput): Promise<T> {
    return this.account.post<T>('/user/accounts', { kind: 'external', ...input });
  }

  async archive(accountId: string): Promise<void> {
    await this.account.delete(`/user/accounts/${encodeURIComponent(accountId)}`);
  }
}

export class OwnAccounts extends Accounts<OwnAccount> {
  open(input: SubAccountInput = {}): Promise<SubAccount> {
    return this.account.post<SubAccount>('/user/accounts', { kind: 'sub', ...input });
  }

  async sub(accountId: string): Promise<SubAccount> {
    return this.account.hevn.verifier.subAccount(await this.get(accountId), accountId);
  }
}

export class Payouts<Account extends HevnAccount = HevnAccount> {
  readonly account: Account;

  constructor(account: Account) {
    this.account = account;
  }

  capabilities<T = ContactCapabilities>(contactId: string, options: { amount?: MoneyAmount; sourceAccount?: SourceAccount } = {}): Promise<T> {
    return this.account.post<T>('/payouts/recipient/capabilities', { contactId, ...options });
  }

  estimate<T = PayoutEstimate>(input: PayoutEstimateInput): Promise<T> {
    return this.account.post<T>('/payouts/quote/dry_run', input);
  }

  quote<T = PayoutQuote>(input: PayoutQuoteInput): Promise<T> {
    return this.account.post<T>('/payouts/quote', input);
  }

  submit<T = PayoutSubmission>(quoteId: string, input: PayoutSubmitInput = {}): Promise<T> {
    return this.account.post<T>('/payouts/quote/submit', { quoteId, ...input });
  }

  status<T = TransferStatus>(quoteId: string): Promise<T> {
    return this.account.transactions.status<T>(quoteId);
  }

  funding<T = PayoutFunding>(quoteId: string): Promise<T> {
    return this.account.get<T>(`/payouts/quote/${encodeURIComponent(quoteId)}/funding`);
  }

  fundingConfirmation(quoteId: string, into: string): Promise<string> {
    return this.account.download(`/payouts/quote/${encodeURIComponent(quoteId)}/funding-confirmation`, {}, into);
  }

  cancel<T = PayoutFunding>(quoteId: string): Promise<T> {
    return this.account.post<T>(`/payouts/quote/${encodeURIComponent(quoteId)}/cancel`);
  }

  async book(input: PayoutInput): Promise<HolderPayout> {
    const { paymentReference, purpose, ...quoteInput } = input;
    const quote = await this.quote(quoteInput);
    if (quote.contactId != null && quote.contactId !== input.contactId) {
      throw new IntentRefused('quote_mismatch', `The quote pays contact ${quote.contactId}, not ${input.contactId}.`);
    }
    if (input.amount !== undefined) this.account.hevn.verifier.quote(quote, { fromAmount: input.amount });
    const submission = await this.submit(quote.quoteId, { paymentReference, purpose, documentIds: input.documentIds });
    return { quote, submission };
  }

  async fromWallet(input: PayoutInput & { sourceAccount: AccountId }, expect: WalletExpectation): Promise<WalletPayout> {
    if (!Hevn.isAccountId(input.sourceAccount)) throw new TypeError('A wallet-funded payout takes the id of an external account as sourceAccount');
    const { quote, submission } = await this.book(input);
    if (expect.quote) this.account.hevn.verifier.quote(quote, expect.quote);
    if (!submission.walletFunding) {
      throw new IntentRefused('authorization_kind', 'The payout is not funded by a wallet transfer.', { mode: submission.executionContract?.mode });
    }
    return { quote, submission, funding: this.account.hevn.verifier.walletFunding(submission.walletFunding, expect.transfer) };
  }
}

export class HolderPayouts extends Payouts<ConnectClient> {
  override async book(input: PayoutInput): Promise<HolderPayout> {
    const booked = await super.book(input);
    if (booked.submission.walletFunding) {
      throw new IntentRefused('authorization_kind', 'The payout is funded by an external account; book it with payouts.fromWallet.');
    }
    return booked;
  }

  signSession<T = ConnectSession>(quoteId: string, redirectUri: string): Promise<T> {
    return this.account.hevn.connect.session<T>({ action: 'sign', payoutId: quoteId, redirectUri });
  }
}

export class SignedPayouts extends Payouts<OwnAccount> {
  async send(input: PayoutInput, expect: Expectation = {}, options: SendOptions = {}): Promise<Settlement<PayoutQuote>> {
    const { quote, submission } = await this.book(input);
    if (expect.quote) this.account.hevn.verifier.quote(quote, expect.quote);
    return this.fund(quote, submission, input.sourceAccount, expect, options);
  }

  async fund(
    quote: PayoutQuote,
    submission: PayoutSubmission,
    source: SourceAccount | undefined,
    expect: Expectation = {},
    options: SendOptions = {},
  ): Promise<Settlement<PayoutQuote>> {
    const { verifier } = this.account.hevn;
    if (submission.walletFunding) {
      if (!expect.transfer) {
        throw new IntentRefused('authorization_kind', 'The payout is funded by a wallet transfer, which this payment did not expect.');
      }
      const funding = verifier.walletFunding(submission.walletFunding, expect.transfer);
      return { quote, submission, funding, receipt: { quoteId: quote.quoteId, status: 'awaiting_funds' } };
    }
    const mode = submission.executionContract?.mode;
    Signing.allowed(mode, expect);
    if (mode === 'deposit_address') {
      const terms = await this.account.signing.debitTerms(quote, submission, source, expect);
      const intent: SigningIntent = { kind: 'payout', quoteId: quote.quoteId, ...(options.proposalId ? { proposalId: options.proposalId } : {}) };
      const receipt = await this.account.signing.run(quote.quoteId, intent, (prepared, expiry) => verifier.debit(prepared, submission, terms, expiry), options);
      return { quote, submission, receipt };
    }
    if (mode === 'message_signature' || mode === 'order_signature') {
      if (Hevn.isAccountId(source)) throw new IntentRefused('unsupported_mode', 'A signed-message payout is paid from the main wallet only.');
      const wallet = expect.intent?.smartWallet ?? (await this.account.smartWallet());
      const intent: SigningIntent = { kind: 'quote_signature', quoteId: quote.quoteId, family: 'payout' };
      const receipt = await this.account.signing.run(
        quote.quoteId,
        intent,
        (prepared, expiry) => verifier.message(prepared, submission, wallet, expiry),
        options,
      );
      return { quote, submission, receipt };
    }
    throw new IntentRefused('unsupported_mode', `The payout is executed by ${String(mode)}, which the SDK cannot check before signing.`, { mode });
  }
}

export class SwapQuotes<Account extends HevnAccount = HevnAccount> {
  readonly account: Account;

  constructor(account: Account) {
    this.account = account;
  }

  quote<T = SwapQuote>(input: SwapQuoteInput): Promise<T> {
    return this.account.post<T>('/moves/quote', input);
  }
}

export class Swaps extends SwapQuotes<OwnAccount> {
  static isMove(input: SwapQuoteInput): boolean {
    return Hevn.isAccountId(input.from) || Hevn.isAccountId(input.to);
  }

  submit<T = Submission>(quoteId: string): Promise<T> {
    return this.account.post<T>('/moves/quote/submit', { quoteId });
  }

  status<T = TransferStatus>(quoteId: string): Promise<T> {
    return this.account.transactions.status<T>(quoteId);
  }

  async book(input: SwapQuoteInput, expect: Expectation = {}): Promise<{ quote: SwapQuote; submission: Submission }> {
    const { verifier } = this.account.hevn;
    const quote = verifier.quote(await this.quote<SwapQuote>(input), expect.quote ?? {});
    if (input.amount !== undefined) verifier.quote(quote, { fromAmount: input.amount });
    if (Swaps.isMove(input)) verifier.move(quote);
    return { quote, submission: await this.submit(quote.quoteId) };
  }

  async send(input: SwapQuoteInput, expect: Expectation = {}, options: SendOptions = {}): Promise<Settlement<SwapQuote>> {
    const { quote, submission } = await this.book(input, expect);
    return this.fund(input, quote, submission, expect, options);
  }

  async fund(
    input: SwapQuoteInput,
    quote: SwapQuote,
    submission: Submission,
    expect: Expectation = {},
    options: SendOptions = {},
  ): Promise<Settlement<SwapQuote>> {
    const { verifier } = this.account.hevn;
    const move = Swaps.isMove(input);
    const mode = submission.executionContract?.mode;
    Signing.allowed(mode, move ? { ...expect, allow: ['debit'] } : expect);
    const route = move ? await this.moveRoute(input, quote, expect) : undefined;
    if (mode === 'deposit_address') {
      const terms = route ?? (await this.account.signing.debitTerms(quote, submission, input.fromToken ?? 'USDC', expect));
      const intent: SigningIntent = { kind: 'swap', quoteId: quote.quoteId };
      const receipt = await this.account.signing.run(quote.quoteId, intent, (prepared, expiry) => verifier.debit(prepared, submission, terms, expiry), options);
      return { quote, submission, receipt };
    }
    if (!move && (mode === 'message_signature' || mode === 'order_signature')) {
      const wallet = expect.intent?.smartWallet ?? (await this.account.smartWallet());
      const intent: SigningIntent = { kind: 'quote_signature', quoteId: quote.quoteId, family: 'swap' };
      const receipt = await this.account.signing.run(
        quote.quoteId,
        intent,
        (prepared, expiry) => verifier.message(prepared, submission, wallet, expiry),
        options,
      );
      return { quote, submission, receipt };
    }
    throw new IntentRefused('unsupported_mode', `The swap is executed by ${String(mode)}, which the SDK cannot check before signing.`, { mode });
  }

  private async moveRoute(input: SwapQuoteInput, quote: SwapQuote, expect: Expectation): Promise<DebitTerms> {
    this.account.hevn.verifier.move(quote);
    const source = input.from ?? 'hevn';
    const destination = input.to ?? 'hevn';
    const from = await this.account.walletOf(source);
    const to = await this.account.walletOf(destination);
    if (HexCheck.same(from, to) || (expect.debit?.address && !HexCheck.same(expect.debit.address, to))) {
      throw new IntentRefused('account_mismatch', `The move must pay ${to}, the address of ${destination}.`, { from, to });
    }
    if (expect.debit?.from && !HexCheck.same(expect.debit.from, from)) {
      throw new IntentRefused('account_mismatch', `The move must leave ${from}, the address of ${source}.`, { from, to });
    }
    const token = quote.fromCurrency;
    if (!Hevn.isWalletToken(token)) throw new IntentRefused('account_mismatch', `A move holds USDC, EURC or RD, not ${token}.`);
    for (const side of [source, destination]) {
      if (!Hevn.isAccountId(side)) continue;
      const held = (await this.account.accounts.sub(side)).assetCode;
      if (held !== token) throw new IntentRefused('account_mismatch', `${side} holds ${held}, and the move is in ${token}.`);
    }
    return { token, amount: expect.debit?.amount ?? quote.fromAmount, address: to, from };
  }
}

export class Signing {
  static readonly AGAIN = new Set(['approval_unavailable', 'quote_changed', 'not_ready', 'provider_unavailable']);
  static readonly ALREADY_SENT = 'payment_already_sent';
  static readonly ATTEMPTS = 3;
  static readonly DEADLINE_MS = 180_000;

  readonly account: OwnAccount;

  constructor(account: OwnAccount) {
    this.account = account;
  }

  static allowed(mode: string | undefined, expect: Expectation): void {
    if (!expect.allow) return;
    const kind = mode === 'deposit_address' ? 'debit' : mode === 'message_signature' || mode === 'order_signature' ? 'intent' : undefined;
    if (kind && !expect.allow.includes(kind)) {
      throw new IntentRefused(
        'authorization_kind',
        `The quote is executed as ${kind === 'debit' ? 'a debit' : 'a signed order'}, which this payment did not allow.`,
        {
          mode,
        },
      );
    }
  }

  prepare<T = SigningPrepared>(intent: SigningIntent, requestExpiry: number): Promise<T> {
    const key = this.account.hevn.requireSigningKey();
    return this.account.post<T>('/signing/payload', { intent, requestExpiry, signingPublicKey: key.publicKey }, { retry: true });
  }

  submit<T = SigningSubmitResult>(approvalId: string, signature: string): Promise<T> {
    const key = this.account.hevn.requireSigningKey();
    return this.account.post<T>('/signing/submit', { approvalId, userAuthorizationSignature: signature, signingPublicKey: key.publicKey });
  }

  async debitTerms(quote: Quote, submission: Submission, source: SourceAccount | undefined, expect: Expectation): Promise<DebitTerms> {
    const expected = expect.debit ?? {};
    let token: WalletToken;
    let from: HexString;
    if (Hevn.isAccountId(source)) {
      const sub = await this.account.accounts.sub(source);
      token = sub.assetCode as WalletToken;
      from = sub.address;
    } else {
      token = source ?? 'USDC';
      from = expected.from ?? expect.intent?.smartWallet ?? (await this.account.smartWallet());
    }
    if (expected.token && expected.token !== token) {
      throw new IntentRefused('debit_mismatch', `The payment is paid in ${token}, expected ${expected.token}.`, { field: 'token' });
    }
    if (expected.from && !HexCheck.same(expected.from, from)) {
      throw new IntentRefused('account_mismatch', `The source wallet is ${from}, expected ${expected.from}.`, { field: 'from' });
    }
    if (Hevn.isWalletToken(quote.fromCurrency) && quote.fromCurrency !== token) {
      throw new IntentRefused('debit_mismatch', `The quote is priced in ${quote.fromCurrency}, and the source holds ${token}.`, { field: 'fromCurrency' });
    }
    const address = (expected.address ?? submission.executionContract?.depositAddress) as HexString;
    return { token, amount: expected.amount ?? quote.fromAmount, address, from };
  }

  async run(
    quoteId: string,
    intent: SigningIntent,
    verify: (prepared: SigningPayload, requestExpiry: number) => DecodedAuthorization<SecpSignRpc>,
    options: SendOptions = {},
  ): Promise<Receipt> {
    const key = this.account.hevn.requireSigningKey({ quoteId });
    const attempts = options.attempts ?? Signing.ATTEMPTS;
    for (let attempt = 1; ; attempt += 1) {
      const requestExpiry = this.account.hevn.now() + REQUEST_EXPIRY_MS;
      let result: SigningSubmitResult;
      try {
        const prepared = await this.prepare(intent, requestExpiry);
        if (prepared.outcome !== 'payload') {
          return { quoteId, status: prepared.outcome === 'proposal' ? 'proposed' : 'applied', proposal: prepared.proposal ?? null };
        }
        const decoded = verify(prepared, requestExpiry);
        result = await this.submit(prepared.approvalId, key.signBytes(decoded.bytes));
      } catch (error) {
        if (error instanceof HevnApiError && error.code === Signing.ALREADY_SENT) return this.settle(quoteId, {}, options);
        const again = error instanceof HevnApiError ? Signing.AGAIN.has(error.code) : !(error instanceof IntentRefused);
        if (!again || attempt >= attempts) throw error;
        await this.account.hevn.sleep(1_000 * attempt);
        continue;
      }
      return this.settle(quoteId, result, options);
    }
  }

  async settle(quoteId: string, result: Partial<SigningSubmitResult>, options: SendOptions = {}): Promise<Receipt> {
    const receipt: Receipt = {
      quoteId,
      status: result.status ?? 'submitted',
      userOperationHash: result.userOperationHash ?? null,
      execution: result.quoteExecution ?? null,
    };
    const deadline = options.deadlineMs ?? Signing.DEADLINE_MS;
    let waited = 0;
    let delay = 1_000;
    for (;;) {
      try {
        const transfer = await this.account.transactions.status(quoteId);
        receipt.transfer = transfer;
        receipt.status = transfer.status;
        if (Hevn.FINAL_STATUSES.has(transfer.status)) return receipt;
      } catch (error) {
        if (!(error instanceof HevnApiError) && !(error instanceof TypeError)) throw error;
      }
      if (waited >= deadline) return receipt;
      await this.account.hevn.sleep(delay);
      waited += delay;
      delay = Math.min(delay * 2, 8_000);
    }
  }
}

export class Kyb {
  readonly account: HevnAccount;

  constructor(account: HevnAccount) {
    this.account = account;
  }

  read<T = unknown>(): Promise<T> {
    return this.account.get<T>('/kyb');
  }

  update<T = unknown>(patch: Record<string, unknown>, options: WriteOptions = {}): Promise<T> {
    return this.account.patch<T>('/kyb', patch, options);
  }

  submit<T = unknown>(): Promise<T> {
    return this.account.post<T>('/kyb/applications');
  }

  applications<T = unknown>(): Promise<T> {
    return this.account.get<T>('/kyb/applications');
  }

  upload<T = unknown>(document: { entityId: string; slot: string; base64: string; name?: string; originName?: string }): Promise<T> {
    return this.account.post<T>('/kyb/documents', document);
  }

  document<T = unknown>(documentId: string): Promise<T> {
    return this.account.get<T>(`/kyb/documents/${encodeURIComponent(documentId)}`);
  }

  railApplications<T = unknown>(): Promise<T> {
    return this.account.get<T>('/kyb/rail-applications');
  }

  uboVerifications<T = unknown>(): Promise<T> {
    return this.account.get<T>('/kyb/ubo-verifications');
  }
}

export class Kyc {
  readonly account: HevnAccount;

  constructor(account: HevnAccount) {
    this.account = account;
  }

  read<T = unknown>(): Promise<T> {
    return this.account.get<T>('/kyc');
  }

  start<T = unknown>(): Promise<T> {
    return this.account.post<T>('/kyc');
  }
}

export class Contacts {
  readonly account: HevnAccount;

  constructor(account: HevnAccount) {
    this.account = account;
  }

  create<T = { id: string }>(body: Record<string, unknown>): Promise<T> {
    return this.account.post<T>('/user/contacts', body);
  }

  list<T = ContactList>(query: { limit?: number; offset?: number } = {}): Promise<T> {
    return this.account.get<T>('/user/contacts', query);
  }

  async *all(pageSize = 100): AsyncGenerator<Contact> {
    for (let offset = 0; ; offset += pageSize) {
      const page = await this.list({ limit: pageSize, offset });
      yield* page.contacts;
      if (page.contacts.length < pageSize || offset + pageSize >= page.total) return;
    }
  }

  get<T = Contact>(contactId: string): Promise<T> {
    return this.account.get<T>(`/user/contacts/${encodeURIComponent(contactId)}`);
  }

  update<T = Contact>(contactId: string, body: Record<string, unknown>): Promise<T> {
    return this.account.patch<T>(`/user/contacts/${encodeURIComponent(contactId)}`, body);
  }

  async remove(contactId: string): Promise<void> {
    await this.account.delete(`/user/contacts/${encodeURIComponent(contactId)}`);
  }

  validate<T = unknown>(body: Record<string, unknown>): Promise<T> {
    return this.account.post<T>('/user/contacts/validation', body);
  }

  matchHolder<T = unknown>(contactId: string): Promise<T> {
    return this.account.post<T>(`/user/contacts/${encodeURIComponent(contactId)}/actions`, { type: 'match_holder' });
  }

  capabilities<T = ContactCapabilities>(contactId: string, options: { amount?: MoneyAmount; sourceAccount?: SourceAccount } = {}): Promise<T> {
    return this.account.post<T>('/payouts/recipient/capabilities', { contactId, ...options });
  }
}

export class Banks {
  readonly account: HevnAccount;

  constructor(account: HevnAccount) {
    this.account = account;
  }

  list<T = BankList>(): Promise<T> {
    return this.account.get<T>('/banks');
  }

  open<T = BankRequest>(input: BankOpenInput): Promise<T> {
    return this.account.post<T>('/banks', input);
  }

  products<T = unknown>(): Promise<T> {
    return this.account.get<T>('/banks/products');
  }

  requests<T = unknown>(): Promise<T> {
    return this.account.get<T>('/banks/requests');
  }

  depositRate<T = unknown>(rail: string): Promise<T> {
    return this.account.get<T>('/banks/deposit-rates', { rail });
  }

  institutions<T = unknown>(query: { method?: string; country?: string } = {}): Promise<T> {
    return this.account.get<T>('/banks/institutions', query);
  }
}

export class Payins {
  readonly account: HevnAccount;

  constructor(account: HevnAccount) {
    this.account = account;
  }

  capabilities<T = unknown>(body: Record<string, unknown>): Promise<T> {
    return this.account.post<T>('/payins/capabilities', body);
  }

  quote<T = Quote>(input: PayinQuoteInput): Promise<T> {
    return this.account.post<T>('/payins/quote', input);
  }

  submit<T = PayinSubmission>(quoteId: string, payer?: Record<string, unknown>): Promise<T> {
    return this.account.post<T>('/payins/quote/submit', payer ? { quoteId, payer } : { quoteId });
  }

  status<T = PayinStatus>(quoteId: string): Promise<T> {
    return this.account.get<T>(`/payins/${encodeURIComponent(quoteId)}/status`);
  }

  cancel<T = PayinStatus>(quoteId: string): Promise<T> {
    return this.account.post<T>(`/payins/${encodeURIComponent(quoteId)}/cancel`);
  }

  pending<T = unknown>(): Promise<T> {
    return this.account.get<T>('/payins/pendings');
  }
}

export class Transactions {
  readonly account: HevnAccount;

  constructor(account: HevnAccount) {
    this.account = account;
  }

  list<T = TransactionList>(query: TransactionQuery = {}): Promise<T> {
    return this.account.get<T>('/transactions', query);
  }

  get<T = unknown>(transactionId: string, query: { key?: string } = {}): Promise<T> {
    return this.account.get<T>(`/transactions/${encodeURIComponent(transactionId)}/details`, query);
  }

  status<T = TransferStatus>(quoteId: string): Promise<T> {
    return this.account.get<T>(`/transactions/${encodeURIComponent(quoteId)}/status`);
  }

  update<T = unknown>(transactionId: string, body: { tag?: string | null; memo?: string | null; documentIds?: string[] }): Promise<T> {
    return this.account.patch<T>(`/transactions/${encodeURIComponent(transactionId)}`, body);
  }

  sync<T = unknown>(): Promise<T> {
    return this.account.post<T>('/transactions/sync');
  }

  export(query: Query, into: string): Promise<string> {
    return this.account.download('/transactions/export', query, into);
  }
}

export class Approvals {
  readonly account: HevnAccount;

  constructor(account: HevnAccount) {
    this.account = account;
  }

  request<T = TransferRequest>(input: TransferRequestInput, options: WriteOptions = {}): Promise<T> {
    return this.account.post<T>('/transfer_requests', input, options);
  }

  list<T = unknown>(query: { limit?: number; offset?: number } = {}): Promise<T> {
    return this.account.get<T>('/proposals', query);
  }

  get<T = Proposal>(proposalId: string): Promise<T> {
    return this.account.get<T>(`/proposals/${encodeURIComponent(proposalId)}`);
  }

  cancel<T = Proposal>(proposalId: string): Promise<T> {
    return this.account.post<T>(`/proposals/${encodeURIComponent(proposalId)}/actions`, { type: 'cancel' });
  }
}

export class Invoices {
  readonly account: HevnAccount;

  constructor(account: HevnAccount) {
    this.account = account;
  }

  list<T = unknown>(): Promise<T> {
    return this.account.get<T>('/invoices');
  }

  create<T = unknown>(body: Record<string, unknown>): Promise<T> {
    return this.account.post<T>('/invoices', body);
  }

  get<T = unknown>(invoiceId: string): Promise<T> {
    return this.account.get<T>(`/invoices/${encodeURIComponent(invoiceId)}`);
  }

  update<T = unknown>(invoiceId: string, body: Record<string, unknown>): Promise<T> {
    return this.account.put<T>(`/invoices/${encodeURIComponent(invoiceId)}`, body);
  }

  shareLinks<T = unknown>(body: Record<string, unknown> = {}): Promise<T> {
    return this.account.post<T>('/invoices/share-links', body);
  }

  pdfLink<T = unknown>(invoiceId: string): Promise<T> {
    return this.account.get<T>(`/invoices/${encodeURIComponent(invoiceId)}/pdf-link`);
  }

  proposePayment<T = TransferRequest>(invoiceId: string, body: Record<string, unknown>, options: WriteOptions = {}): Promise<T> {
    return this.account.post<T>(`/invoices/${encodeURIComponent(invoiceId)}/payment-proposals`, body, options);
  }
}

export class Escrow {
  readonly account: HevnAccount;

  constructor(account: HevnAccount) {
    this.account = account;
  }

  list<T = CursorPage<unknown>>(query?: Query): Promise<T> {
    return this.account.get<T>('/escrow', query);
  }

  create<T = unknown>(deal: Record<string, unknown>): Promise<T> {
    return this.account.post<T>('/escrow', deal);
  }

  get<T = unknown>(escrowId: string): Promise<T> {
    return this.account.get<T>(`/escrow/${encodeURIComponent(escrowId)}`);
  }

  config<T = unknown>(): Promise<T> {
    return this.account.get<T>('/escrow/config');
  }

  actions<T = unknown>(escrowId: string): Promise<T> {
    return this.account.get<T>(`/escrow/${encodeURIComponent(escrowId)}/actions`);
  }

  action<T = unknown>(escrowId: string, actionId: string): Promise<T> {
    return this.account.get<T>(`/escrow/${encodeURIComponent(escrowId)}/actions/${encodeURIComponent(actionId)}`);
  }

  sync<T = unknown>(escrowId: string): Promise<T> {
    return this.account.post<T>(`/escrow/${encodeURIComponent(escrowId)}/sync`);
  }
}

export class Catalog {
  readonly hevn: Hevn;

  constructor(hevn: Hevn) {
    this.hevn = hevn;
  }

  chains<T = ChainCatalog>(): Promise<T> {
    return this.hevn.get<T>('/public/chains');
  }

  rate<T = Rate>(from: string, to: string): Promise<T> {
    return this.hevn.get<T>('/utils/rates', { from, to });
  }
}

export class Sandbox {
  readonly account: HevnAccount;

  constructor(account: HevnAccount) {
    this.account = account;
  }

  treasury<T = SandboxTreasury>(): Promise<T> {
    return this.account.get<T>('/sandbox/treasury');
  }

  deposit<T = SandboxTransfer>(input: SandboxDepositInput, options: WriteOptions = {}): Promise<T> {
    return this.account.post<T>('/sandbox/deposits', input, { idempotencyKey: options.idempotencyKey ?? randomUUID() });
  }

  faucet<T = SandboxTransfer>(input: SandboxCryptoDepositInput, options: WriteOptions = {}): Promise<T> {
    return this.account.post<T>('/sandbox/crypto/deposits', input, { idempotencyKey: options.idempotencyKey ?? randomUUID() });
  }

  completePayin<T = SandboxTransfer>(quoteId: string): Promise<T> {
    return this.account.post<T>(`/sandbox/payins/${encodeURIComponent(quoteId)}/complete`);
  }

  kybStatus<T = unknown>(body: { status: 'approved' | 'rfi' | 'rejected'; comment?: string }): Promise<T> {
    return this.account.post<T>('/sandbox/kyb/status', body);
  }

  payoutStatus<T = SandboxTransfer>(payoutId: string, body: { status: 'submitted' | 'settled' | 'failed' | 'refunded' }): Promise<T> {
    return this.account.post<T>(`/sandbox/payouts/${encodeURIComponent(payoutId)}/status`, body);
  }
}
