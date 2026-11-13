import { randomUUID } from 'node:crypto';

import { HexCheck } from './encoding.ts';
import { API_SUFFIX, APPROVAL_WINDOW_MS, ENVIRONMENTS, resolveEnvironment, type Environment, type EnvironmentName } from './environment.ts';
import { Http, HevnApiError, pollUntil, saveTo, Session, sleep, type Fetch, type PollOptions, type Query, type RequestOptions } from './http.ts';
import type {
  AccountId,
  AccountKey,
  ChainList,
  Client,
  ClientAccount,
  ClientBalance,
  ClientCreateInput,
  ClientId,
  CoSignable,
  ConnectSession,
  ConnectSessionInput,
  Contact,
  ContactCapabilities,
  CoSignExpectation,
  EscrowActionInput,
  EscrowActionResult,
  EscrowCreateInput,
  EscrowDeal,
  ExpectedQuote,
  ExpectedTransfer,
  ExternalAccountInput,
  Hex as HexString,
  HolderPayout,
  HolderPayoutInput,
  LedgerSync,
  MoneyAmount,
  Page,
  Payin,
  PayinCreateInput,
  PayinInstructions,
  Payout,
  PayoutCreateInput,
  PayoutPreview,
  PayoutRead,
  PayoutStatus,
  Rail,
  RailList,
  RailOpenInput,
  RailRate,
  Rate,
  Receipt,
  SandboxCredit,
  SandboxDepositInput,
  SandboxPayoutMove,
  SandboxTreasury,
  SubAccount,
  SubAccountInput,
  Swap,
  SwapCreateInput,
  SwapPreview,
  SwapRead,
  Tokens,
  Transaction,
  TransactionDetail,
  TransactionSummary,
  WalletPayout,
  WalletPayoutInput,
  WalletTransfer,
} from './intents.ts';
import type { DeveloperKey } from './key.ts';
import { IntentRefused } from './payload.ts';
import { IntentVerifier } from './verify.ts';

export interface HevnOptions {
  key: DeveloperKey;
  email: string;
  environment?: EnvironmentName | Environment;
  fetch?: Fetch;
  refreshToken?: string;
  now?: () => number;
}

export interface WalletExpectation {
  transfer: ExpectedTransfer;
  quote?: ExpectedQuote;
}

export interface FlowOptions {
  idempotencyKey?: string;
  reopenAttempts?: number;
  deadlineMs?: number;
}

export interface Settlement<Prepared> {
  prepared: Prepared;
  receipt: Receipt;
  transfer?: WalletTransfer;
}

export interface WalletFunding {
  payout: WalletPayout;
  /** The transfer the customer's wallet sends. Absent once the payout has moved on. */
  transfer?: WalletTransfer;
}

export class ReopenRequired extends Error {
  override name = 'ReopenRequired';
}

/** The JSON verbs over one way of sending a request: as the integrator itself (`Hevn`) or for one account (`HevnAccount`). */
export abstract class Api {
  abstract readonly http: Http;

  abstract request(method: string, path: string, options?: RequestOptions): Promise<Response>;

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

/**
 * The session of one integrator. Three entry points hang off it, one per way of holding money:
 * `own` (your integrator account and its sub accounts, signed with the developer key), `connect` (clients linked
 * through HEVN Connect, whose holder signs) and `externalWallets` (clients created through the API, whose own wallet pays).
 * Calls made on `Hevn` itself send no `X-Hevn-Account`.
 */
export class Hevn extends Api {
  static readonly CONFIRM_AGAIN = new Set(['funding_in_progress', 'bundler_rejected', 'bundler_unavailable']);
  static readonly REOPEN = new Set(['funding_attempt_expired']);

  static isAccountId(account: unknown): account is AccountId {
    return typeof account === 'string' && account.startsWith('acc_');
  }

  static accountId(value: string): AccountId {
    if (!/^acc_[A-Za-z0-9]+$/.test(value)) throw new TypeError(`${value} is not an acc_… account id`);
    return value as AccountId;
  }

  static clientId(value: string): ClientId {
    if (!/^cl_[A-Za-z0-9]+$/.test(value)) throw new TypeError(`${value} is not a cl_… client id`);
    return value as ClientId;
  }

  readonly http: Http;
  readonly session: Session;
  readonly key: DeveloperKey;
  readonly verifier: IntentVerifier;

  readonly own: IntegratorAccount;
  readonly connect: Connect;
  readonly externalWallets: ExternalWallets;
  readonly clients: Clients;
  readonly escrow: Escrow;
  readonly catalog: Catalog;

  constructor(options: HevnOptions) {
    super();
    const environment = resolveEnvironment(options.environment ?? Hevn.environmentFromEnv());
    this.key = options.key;
    this.http = new Http(environment, options.fetch);
    this.verifier = new IntentVerifier({ environment, now: options.now });
    this.session = new Session({
      http: this.http,
      key: options.key,
      email: options.email,
      verifier: this.verifier,
      refreshToken: options.refreshToken,
      now: options.now,
    });
    this.own = new IntegratorAccount(this);
    this.connect = new Connect(this);
    this.externalWallets = new ExternalWallets(this);
    this.clients = new Clients(this);
    this.escrow = new Escrow(this);
    this.catalog = new Catalog(this);
  }

  /**
   * `HEVN_ENV` picks the environment. `HEVN_API_URL` and `HEVN_PRIVY_APP_ID` point it at another deployment,
   * e.g. a local backend on its own Privy app; approvals are still verified against that app id.
   */
  static environmentFromEnv(): Environment {
    const base = ENVIRONMENTS[process.env.HEVN_ENV === 'production' ? 'production' : 'sandbox'];
    return {
      ...base,
      apiUrl: process.env.HEVN_API_URL || base.apiUrl,
      privyAppId: process.env.HEVN_PRIVY_APP_ID || base.privyAppId,
    };
  }

  get environment(): Environment {
    return this.http.environment;
  }

  login(): Promise<Tokens> {
    return this.session.login();
  }

  async request(method: string, path: string, options: RequestOptions = {}, account?: ClientId): Promise<Response> {
    for (let retried = false; ; retried = true) {
      const headers: Record<string, string> = { authorization: `Bearer ${await this.session.token(retried)}` };
      if (account) headers['x-hevn-account'] = account;
      const response = await this.http.send(method, path, headers, options);
      if (response.status !== 401 || retried) return response;
    }
  }
}

/** HEVN Connect: the customer links a HEVN account in the sign-in window and approves each payout there. */
export class Connect {
  readonly hevn: Hevn;

  constructor(hevn: Hevn) {
    this.hevn = hevn;
  }

  /** A short-lived session of the sign-in window: `link` an account, `sign` one payout, or `verify` an individual. */
  session<T = ConnectSession>(input: ConnectSessionInput): Promise<T> {
    return this.hevn.post<T>('/connect/sessions', input);
  }

  /** Exchanges the code the window returned for the client the holder linked. */
  link<T = Client>(code: string, options: { idempotencyKey?: string } = {}): Promise<T> {
    return this.hevn.post<T>('/clients/link', { code }, options);
  }

  client(clientId: string): ConnectClient {
    return new ConnectClient(this.hevn, Hevn.clientId(clientId));
  }
}

/** External wallets: the client is created through the API and its money settles on a wallet the customer holds. */
export class ExternalWallets {
  readonly hevn: Hevn;

  constructor(hevn: Hevn) {
    this.hevn = hevn;
  }

  /** Requests a company client. HEVN enables this per integrator; without the grant it answers `403 client_creation_not_enabled`. */
  create<T = Client>(input: ClientCreateInput, options: { idempotencyKey?: string } = {}): Promise<T> {
    return this.hevn.post<T>('/clients', input, options);
  }

  client(clientId: string): ExternalWalletClient {
    return new ExternalWalletClient(this.hevn, Hevn.clientId(clientId));
  }
}

/** Every client of the integrator, linked or created, and what any of them takes whichever way it holds its money. */
export class Clients {
  readonly hevn: Hevn;

  constructor(hevn: Hevn) {
    this.hevn = hevn;
  }

  list<T = Client>(query?: Query): Promise<Page<T>> {
    return this.hevn.get<Page<T>>('/clients', query);
  }

  /** A client without its way of paying: profile, KYB, virtual accounts, payins and the ledger. Payouts are on `connect.client` and `externalWallets.client`. */
  client(clientId: string): ClientHandle {
    return new ClientHandle(this.hevn, Hevn.clientId(clientId));
  }
}

/**
 * One HEVN account the calls act on, named in `X-Hevn-Account`: your integrator account or a client.
 * It carries what every account takes; who may sign for its money is what the three subclasses add.
 */
export abstract class HevnAccount extends Api {
  readonly hevn: Hevn;
  readonly kyb = new Kyb(this);
  readonly documents = new Documents(this);
  readonly contacts = new Contacts(this);
  readonly banks = new Banks(this);
  readonly payins = new Payins(this);
  readonly transactions = new Transactions(this);
  readonly sandbox = new Sandbox(this);

  constructor(hevn: Hevn) {
    super();
    this.hevn = hevn;
  }

  abstract id(): Promise<ClientId>;

  get http(): Http {
    return this.hevn.http;
  }

  async request(method: string, path: string, options: RequestOptions = {}): Promise<Response> {
    return this.hevn.request(method, path, options, await this.id());
  }

  profile<T = Client>(): Promise<T> {
    return this.get<T>('/client');
  }

  update<T = Client>(body: Record<string, unknown>): Promise<T> {
    return this.patch<T>('/client', body);
  }

  balance<T = ClientBalance>(): Promise<T> {
    return this.get<T>('/client/balance');
  }
}

/**
 * Your integrator account: its main wallet and its sub accounts. The developer key signs for these and for nothing else,
 * so the co-signed flows (`payouts.send`, `swaps.send`, a sub account) exist here and on no client.
 */
export class IntegratorAccount extends HevnAccount {
  readonly accounts = new OwnAccounts(this);
  readonly payouts = new SignedPayouts(this);
  readonly swaps = new Swaps(this);

  /** Your own `cl_…` id: the `userId` of the session, which is opened here when there is none yet. */
  async id(): Promise<ClientId> {
    if (!this.hevn.session.userId) await this.hevn.session.token();
    return this.hevn.session.userId as ClientId;
  }

  async smartWallet(): Promise<HexString> {
    const client = await this.profile();
    if (!HexCheck.isAddress(client.baseSmartWallet)) {
      throw new IntentRefused('intent_mismatch', `Account ${client.id} has no Base smart wallet yet.`);
    }
    return client.baseSmartWallet;
  }

  async walletOf(account: AccountKey | AccountId): Promise<HexString> {
    return Hevn.isAccountId(account) ? (await this.accounts.sub(account)).address : this.smartWallet();
  }

  /**
   * A confirm that answers `submitted` with a `pollUrl` is read there until it settles; confirming again is refused once
   * the signature is used. A read that fails, or that still says `awaitingSignature` right after the confirm, is read
   * again. At the deadline the receipt is returned as it stands, `submitted`: the payment was accepted and is still settling.
   */
  private async readUntilSettled(receipt: Receipt, until: number): Promise<Receipt> {
    const path = receipt.pollUrl!.slice(receipt.pollUrl!.indexOf(API_SUFFIX) + API_SUFFIX.length);
    let delay = 1_000;
    for (;;) {
      try {
        const read = await this.get<Receipt>(path);
        if (read.status === 'settled' || read.status === 'failed') {
          return { ...receipt, status: read.status, transactionHash: read.transactionHash ?? receipt.transactionHash, failure: read.failure ?? null };
        }
      } catch {
        // A read that failed is read again; confirming again would be refused.
      }
      if (Date.now() > until) return receipt;
      await sleep(delay);
      delay = Math.min(delay * 2, 8_000);
    }
  }

  async confirmUntilSettled(path: string, signature: string, options: { deadlineMs?: number } = {}): Promise<Receipt> {
    const until = Date.now() + (options.deadlineMs ?? 180_000);
    let delay = 1_000;
    let accepted: Receipt | null = null;
    for (;;) {
      let reason = 'submitted';
      try {
        const receipt = await this.post<Receipt>(path, { signature, publicKey: this.hevn.key.publicKey });
        if (receipt.status !== 'submitted') return receipt;
        if (receipt.pollUrl) return await this.readUntilSettled(receipt, until);
        accepted = receipt;
      } catch (error) {
        if (!(error instanceof HevnApiError)) {
          reason = (error as Error).message;
        } else if (error.code === 'already_funded') {
          return { id: '', status: 'settled', transactionHash: (error.details.transactionHash as string) ?? null };
        } else if (Hevn.REOPEN.has(error.code)) {
          throw new ReopenRequired(path);
        } else if (Hevn.CONFIRM_AGAIN.has(error.code)) {
          reason = error.code;
        } else {
          throw error;
        }
      }
      if (Date.now() > until) {
        if (accepted) return accepted;
        throw new Error(`${path} still ${reason}`);
      }
      await sleep(delay);
      delay = Math.min(delay * 2, 8_000);
    }
  }

  async coSign<Prepared extends CoSignable>(
    open: (idempotencyKey: string) => Promise<Prepared>,
    confirmPath: (prepared: Prepared) => string,
    expect: CoSignExpectation,
    windowMs: number,
    options: FlowOptions,
    source?: AccountKey | AccountId,
  ): Promise<Settlement<Prepared>> {
    const idempotencyKey = options.idempotencyKey ?? randomUUID();
    let expected = expect;
    for (let attempt = 0; ; attempt += 1) {
      const prepared = await open(idempotencyKey);
      const status = (prepared as { status?: string }).status;
      if (prepared.authorization === 'client') {
        throw new IntentRefused('authorization_kind', 'The response leaves the payment to an account holder to sign, which your own account never does.', {
          authorization: prepared.authorization,
        });
      }
      if (prepared.authorization === 'debit' && expected.debit && expected.debit.from === undefined) {
        const from = Hevn.isAccountId(source) ? await this.walletOf(source) : (expected.intent?.smartWallet ?? (await this.smartWallet()));
        expected = { ...expected, debit: { ...expected.debit, from } };
      }
      if (prepared.authorization === 'wallet' && status === 'awaitingSignature') {
        const transfer = this.hevn.verifier.walletTransfer(prepared, expected);
        return { prepared, receipt: { id: prepared.id, status: 'awaitingSignature' }, transfer };
      }
      if (prepared.approval == null && status !== 'awaitingSignature') {
        return { prepared, receipt: { id: prepared.id, status: status as Receipt['status'] } };
      }
      const decoded = this.hevn.verifier.coSign(prepared, expected, windowMs);
      const signature = this.hevn.key.signBytes(decoded.bytes);
      try {
        const receipt = await this.confirmUntilSettled(confirmPath(prepared), signature, options);
        if (receipt.status !== 'failed' || attempt >= (options.reopenAttempts ?? 2))
          return { prepared, receipt: { ...receipt, id: receipt.id || prepared.id } };
      } catch (error) {
        if (!(error instanceof ReopenRequired) || attempt >= (options.reopenAttempts ?? 2)) throw error;
      }
    }
  }
}

/** A client: an account of one of your customers. The developer key reads and configures it and never signs for its money. */
export class ClientHandle extends HevnAccount {
  readonly clientId: ClientId;
  readonly accounts: ClientAccounts = new ClientAccounts(this);

  constructor(hevn: Hevn, clientId: ClientId) {
    super(hevn);
    this.clientId = clientId;
  }

  id(): Promise<ClientId> {
    return Promise.resolve(this.clientId);
  }
}

/** A client linked through HEVN Connect. Its money is on its own main wallet; a payout is booked here and approved by the holder. */
export class ConnectClient extends ClientHandle {
  readonly payouts = new HolderPayouts(this);
  readonly swaps = new SwapPreviews(this);
}

/** A client created through the API. Its money is on external accounts: addresses the customer holds and pays from. */
export class ExternalWalletClient extends ClientHandle {
  override readonly accounts = new ExternalAccounts(this);
  readonly payouts = new WalletPayouts(this);
}

/** The `acc_…` accounts of a HEVN account, both kinds: read-only. */
export class ClientAccounts<Account extends HevnAccount = HevnAccount> {
  readonly account: Account;

  constructor(account: Account) {
    this.account = account;
  }

  list<T = ClientAccount>(query?: Query): Promise<Page<T>> {
    return this.account.get<Page<T>>('/client/accounts', query);
  }

  get<T = ClientAccount>(accountId: string): Promise<T> {
    return this.account.get<T>(`/client/accounts/${encodeURIComponent(accountId)}`);
  }
}

/** External accounts: addresses the account holder keeps and signs for. */
export class ExternalAccounts<Account extends HevnAccount = HevnAccount> extends ClientAccounts<Account> {
  /** The same address with the same label answers the same account. */
  register<T = ClientAccount>(input: ExternalAccountInput, options: { idempotencyKey?: string } = {}): Promise<T> {
    return this.account.post<T>('/client/accounts', input, options);
  }

  /** Archives an external account and closes the virtual accounts opened on it. A sub account answers `409 account_archive_unsupported`. */
  archive<T = ClientAccount>(accountId: string, options: { idempotencyKey?: string } = {}): Promise<T> {
    return this.account.delete<T>(`/client/accounts/${encodeURIComponent(accountId)}`, options);
  }
}

/** The accounts of your integrator account: sub accounts, opened and signed for with the developer key, next to external ones. */
export class OwnAccounts extends ExternalAccounts<IntegratorAccount> {
  /** Opens a sub account. The label together with the asset is the idempotency anchor: repeating them answers the account that carries them. */
  open(input: SubAccountInput = {}): Promise<SubAccount> {
    return this.account.post<SubAccount>('/client/accounts', { kind: 'sub', ...input });
  }

  /** Reads an account and refuses one that is not a sub account of yours on Base. */
  async sub(accountId: string): Promise<SubAccount> {
    return this.account.hevn.verifier.subAccount(await this.get(accountId), accountId);
  }
}

/** What every account may do with payouts: price one and read one. */
export class Payouts<Account extends HevnAccount = HevnAccount> {
  readonly account: Account;

  constructor(account: Account) {
    this.account = account;
  }

  preview<T = PayoutPreview>(rail: string, amount: MoneyAmount): Promise<T> {
    return this.account.post<T>('/payouts/preview', { rail, amount });
  }

  get<T = PayoutRead>(payoutId: string): Promise<T> {
    return this.account.get<T>(`/payouts/${encodeURIComponent(payoutId)}`);
  }
}

/** Payouts of your integrator account: prepared, verified, co-signed with the developer key and confirmed. */
export class SignedPayouts extends Payouts<IntegratorAccount> {
  create(input: PayoutCreateInput, options: { idempotencyKey: string }): Promise<Payout> {
    return this.account.post<Payout>('/payouts', { ...input, publicKey: this.account.hevn.key.publicKey }, options);
  }

  confirm(payoutId: string, signature: string): Promise<Receipt> {
    return this.account.post<Receipt>(`/payouts/${encodeURIComponent(payoutId)}/confirm`, { signature, publicKey: this.account.hevn.key.publicKey });
  }

  verify(payout: Payout, expect: CoSignExpectation) {
    return this.account.hevn.verifier.coSign(payout, expect, APPROVAL_WINDOW_MS.payout);
  }

  verifyTransfer(payout: Payout, expect: CoSignExpectation): WalletTransfer {
    return this.account.hevn.verifier.walletTransfer(payout, expect);
  }

  send(input: PayoutCreateInput, expect: CoSignExpectation, options: FlowOptions = {}): Promise<Settlement<Payout>> {
    const bound = Hevn.isAccountId(input.sourceAccount);
    return this.account.coSign(
      (idempotencyKey) => this.create(input, { idempotencyKey }),
      (payout) => `/payouts/${encodeURIComponent(payout.id)}/confirm`,
      bound ? { ...expect, intent: undefined, allow: expect.allow?.filter((kind) => kind !== 'intent') } : expect,
      APPROVAL_WINDOW_MS.payout,
      options,
      input.sourceAccount,
    );
  }
}

/** Payouts of a client linked through HEVN Connect: booked by you, approved by the holder in a `sign` session. */
export class HolderPayouts extends Payouts {
  /** Books the payout and answers it only when it waits for the holder: nothing to sign with the developer key, nothing for a wallet to send. */
  async book(input: HolderPayoutInput, options: { idempotencyKey: string }): Promise<HolderPayout> {
    const payout = await this.account.post<Payout>('/payouts', input, options);
    if (payout.authorization !== 'client' || payout.approval || payout.debit || payout.intent || payout.transfer) {
      throw new IntentRefused('authorization_kind', `The payout authorizes a ${String(payout.authorization)}, not the holder's own signature.`, {
        authorization: payout.authorization,
      });
    }
    return payout as HolderPayout;
  }
}

/** Payouts funded by an external account: booked by you, paid by one transfer the customer's wallet sends. */
export class WalletPayouts extends Payouts {
  /** Books the payout and checks the transfer instruction before returning it: chain, token contract, sender and amount. */
  async book(input: WalletPayoutInput, expect: WalletExpectation, options: { idempotencyKey: string }): Promise<WalletFunding> {
    const payout = await this.account.post<Payout>('/payouts', input, options);
    if (payout.authorization !== 'wallet') {
      throw new IntentRefused('authorization_kind', `The payout authorizes a ${String(payout.authorization)}, not a wallet transfer.`, {
        authorization: payout.authorization,
      });
    }
    if (payout.status !== 'awaitingSignature') return { payout: payout as WalletPayout };
    return { payout: payout as WalletPayout, transfer: this.account.hevn.verifier.walletTransfer(payout, expect) };
  }
}

/** Pricing a swap reserves nothing and is open to every account that holds a main wallet. */
export class SwapPreviews<Account extends HevnAccount = HevnAccount> {
  readonly account: Account;

  constructor(account: Account) {
    this.account = account;
  }

  preview<T = SwapPreview>(input: SwapCreateInput): Promise<T> {
    return this.account.post<T>('/swaps/preview', input);
  }
}

/** Swaps between the accounts of your integrator account, and moves to, from and between its sub accounts. */
export class Swaps extends SwapPreviews<IntegratorAccount> {
  create(input: SwapCreateInput, options: { idempotencyKey: string }): Promise<Swap> {
    return this.account.post<Swap>('/swaps', { ...input, publicKey: this.account.hevn.key.publicKey }, options);
  }

  get<T = SwapRead>(swapId: string): Promise<T> {
    return this.account.get<T>(`/swaps/${encodeURIComponent(swapId)}`);
  }

  confirm(swapId: string, signature: string): Promise<Receipt> {
    return this.account.post<Receipt>(`/swaps/${encodeURIComponent(swapId)}/confirm`, { signature, publicKey: this.account.hevn.key.publicKey });
  }

  verify(swap: Swap, expect: CoSignExpectation) {
    return this.account.hevn.verifier.coSign(swap, expect, APPROVAL_WINDOW_MS.swap);
  }

  async send(input: SwapCreateInput, expect: CoSignExpectation, options: FlowOptions = {}): Promise<Settlement<Swap>> {
    const move = Hevn.isAccountId(input.sourceAccount) || Hevn.isAccountId(input.destinationAccount);
    return this.account.coSign(
      async (idempotencyKey) => {
        const swap = await this.create(input, { idempotencyKey });
        return move ? this.account.hevn.verifier.move(swap, input) : swap;
      },
      (swap) => `/swaps/${encodeURIComponent(swap.id)}/confirm`,
      move ? await this.moveExpectation(input, expect) : expect,
      APPROVAL_WINDOW_MS.swap,
      options,
      input.sourceAccount,
    );
  }

  private async moveExpectation(input: SwapCreateInput, expect: CoSignExpectation): Promise<CoSignExpectation> {
    if (!expect.debit) throw new IntentRefused('authorization_kind', 'A move to or from a sub account is a debit, and no expected debit was given.');
    const from = await this.account.walletOf(input.sourceAccount);
    const to = await this.account.walletOf(input.destinationAccount);
    if (HexCheck.same(from, to) || (expect.debit.address && !HexCheck.same(expect.debit.address, to))) {
      throw new IntentRefused('account_mismatch', `The move must pay ${to}, the address of ${input.destinationAccount}.`, { from, to });
    }
    if (expect.debit.from && !HexCheck.same(expect.debit.from, from)) {
      throw new IntentRefused('account_mismatch', `The move must leave ${from}, the address of ${input.sourceAccount}.`, { from, to });
    }
    return { ...expect, debit: { ...expect.debit, address: to, from }, intent: undefined, transfer: undefined, allow: ['debit'] };
  }
}

/** Escrow deals you operate between two clients. Every escrow route refuses `X-Hevn-Account`, so they are called as the integrator. */
export class Escrow {
  static readonly PENDING = new Set(['signing', 'submitted']);
  static readonly REPREPARE = new Set(['approval_expired', 'approval_consumed']);

  readonly hevn: Hevn;

  constructor(hevn: Hevn) {
    this.hevn = hevn;
  }

  create(input: EscrowCreateInput, options: { idempotencyKey: string }): Promise<EscrowDeal> {
    return this.hevn.post<EscrowDeal>('/escrow', input, options);
  }

  list(query?: Query): Promise<Page<EscrowDeal>> {
    return this.hevn.get<Page<EscrowDeal>>('/escrow', query);
  }

  get(escrowId: string): Promise<EscrowDeal> {
    return this.hevn.get<EscrowDeal>(`/escrow/${encodeURIComponent(escrowId)}`);
  }

  sync(escrowId: string): Promise<EscrowDeal> {
    return this.hevn.post<EscrowDeal>(`/escrow/${encodeURIComponent(escrowId)}/sync`);
  }

  prepare(escrowId: string, input: EscrowActionInput, options: { idempotencyKey: string }): Promise<EscrowActionResult> {
    return this.hevn.post<EscrowActionResult>(`/escrow/${encodeURIComponent(escrowId)}/actions`, input, options);
  }

  confirm(escrowId: string, idempotencyKey: string, signature: string): Promise<EscrowActionResult> {
    return this.hevn.post<EscrowActionResult>(`/escrow/${encodeURIComponent(escrowId)}/actions/${encodeURIComponent(idempotencyKey)}/confirm`, {
      signature,
      publicKey: this.hevn.key.publicKey,
    });
  }

  async open(input: EscrowCreateInput, options: FlowOptions & { poll?: PollOptions } = {}): Promise<EscrowActionResult> {
    const key = options.idempotencyKey ?? randomUUID();
    return this.drive(
      async () => {
        const deal = await this.create(input, { idempotencyKey: key });
        if (!deal.action) throw new IntentRefused('escrow_mismatch', 'The new escrow carries no approve action.');
        return { deal, action: deal.action, events: [] };
      },
      { action: 'approve' },
      options,
    );
  }

  async run(escrowId: string, input: EscrowActionInput, options: FlowOptions & { poll?: PollOptions } = {}): Promise<EscrowActionResult> {
    const idempotencyKey = options.idempotencyKey ?? randomUUID();
    return this.drive(
      () => this.prepare(escrowId, input, { idempotencyKey }),
      { action: input.action, amount: input.amount, feeBps: input.feeBps, idempotencyKey },
      options,
    );
  }

  private async drive(
    prepare: () => Promise<EscrowActionResult>,
    expected: Parameters<IntentVerifier['escrow']>[1],
    options: FlowOptions & { poll?: PollOptions },
  ): Promise<EscrowActionResult> {
    for (let attempt = 0; ; attempt += 1) {
      const prepared = await prepare();
      if (prepared.action.status !== 'awaitingSignature') return this.settle(prepared, options.poll);
      const decoded = this.hevn.verifier.escrow(prepared, expected);
      const signature = this.hevn.key.signBytes(decoded.bytes);
      try {
        const result = await this.confirmWithBackoff(prepared.deal.id, prepared.action.idempotencyKey, signature, options.deadlineMs);
        return this.settle(result, options.poll);
      } catch (error) {
        const again = error instanceof HevnApiError && Escrow.REPREPARE.has(error.code);
        if (!again || attempt >= (options.reopenAttempts ?? 2)) throw error;
      }
    }
  }

  private async confirmWithBackoff(escrowId: string, idempotencyKey: string, signature: string, deadlineMs = 180_000): Promise<EscrowActionResult> {
    const until = Date.now() + deadlineMs;
    let delay = 1_000;
    for (;;) {
      try {
        return await this.confirm(escrowId, idempotencyKey, signature);
      } catch (error) {
        const transient = !(error instanceof HevnApiError) || Hevn.CONFIRM_AGAIN.has(error.code);
        if (!transient || Date.now() > until) throw error;
      }
      await sleep(delay);
      delay = Math.min(delay * 2, 8_000);
    }
  }

  private async settle(result: EscrowActionResult, poll: PollOptions = {}): Promise<EscrowActionResult> {
    if (!Escrow.PENDING.has(result.action.status)) return result;
    const deal = await pollUntil(
      () => this.sync(result.deal.id),
      (synced) => !Escrow.PENDING.has(synced.action?.status ?? ''),
      { firstMs: 15_000, ...poll },
    );
    return { ...result, deal, action: deal.action ?? result.action };
  }
}

export class Kyb {
  readonly account: HevnAccount;

  constructor(account: HevnAccount) {
    this.account = account;
  }

  read<T = unknown>(): Promise<T> {
    return this.account.get<T>('/client/kyb');
  }

  submit<T = unknown>(body: Record<string, unknown>, options: { idempotencyKey?: string } = {}): Promise<T> {
    return this.account.put<T>('/client/kyb', body, options);
  }

  complete<T = unknown>(options: { idempotencyKey?: string } = {}): Promise<T> {
    return this.account.post<T>('/client/kyb/complete', {}, options);
  }
}

export class Contacts {
  readonly account: HevnAccount;

  constructor(account: HevnAccount) {
    this.account = account;
  }

  create<T = Contact>(body: Record<string, unknown>, options: { idempotencyKey?: string } = {}): Promise<T> {
    return this.account.post<T>('/contacts', body, options);
  }

  list<T = Contact>(query?: Query): Promise<Page<T>> {
    return this.account.get<Page<T>>('/contacts', query);
  }

  get<T = Contact>(contactId: string): Promise<T> {
    return this.account.get<T>(`/contacts/${encodeURIComponent(contactId)}`);
  }

  update<T = Contact>(contactId: string, body: Record<string, unknown>, options: { idempotencyKey?: string } = {}): Promise<T> {
    return this.account.patch<T>(`/contacts/${encodeURIComponent(contactId)}`, body, options);
  }

  remove<T = Contact>(contactId: string, options: { idempotencyKey?: string } = {}): Promise<T> {
    return this.account.delete<T>(`/contacts/${encodeURIComponent(contactId)}`, options);
  }

  capabilities<T = ContactCapabilities>(contactId: string, query?: { amount?: MoneyAmount }): Promise<T> {
    return this.account.get<T>(`/contacts/${encodeURIComponent(contactId)}/capabilities`, query);
  }
}

export class Banks {
  readonly account: HevnAccount;

  constructor(account: HevnAccount) {
    this.account = account;
  }

  /** Without `accountId`: every product and every virtual account of the client, those of its accounts included. With it: only the ones opened on that account. */
  list<T = RailList>(query?: { accountId?: AccountId }): Promise<T> {
    return this.account.get<T>('/banks', query);
  }

  open<T = Rail>(input: RailOpenInput, options: { idempotencyKey?: string } = {}): Promise<T> {
    return this.account.post<T>('/banks', input, options);
  }

  get<T = Rail>(product: string, query?: { accountId?: AccountId }): Promise<T> {
    return this.account.get<T>(`/banks/${encodeURIComponent(product)}`, query);
  }

  rate<T = RailRate>(product: string): Promise<T> {
    return this.account.get<T>(`/banks/${encodeURIComponent(product)}/rate`);
  }
}

export class Payins {
  readonly account: HevnAccount;

  constructor(account: HevnAccount) {
    this.account = account;
  }

  create<T = Payin>(input: PayinCreateInput, options: { idempotencyKey?: string } = {}): Promise<T> {
    return this.account.post<T>('/payins', input, options);
  }

  instructions<T = PayinInstructions>(payinId: string, body: Record<string, unknown> = {}, options: { idempotencyKey?: string } = {}): Promise<T> {
    return this.account.post<T>(`/payins/${encodeURIComponent(payinId)}/instructions`, body, options);
  }

  get<T = Payin>(payinId: string): Promise<T> {
    return this.account.get<T>(`/payins/${encodeURIComponent(payinId)}`);
  }
}

export class Transactions {
  readonly account: HevnAccount;

  constructor(account: HevnAccount) {
    this.account = account;
  }

  list<T = Transaction>(query?: Query): Promise<Page<T>> {
    return this.account.get<Page<T>>('/transactions', query);
  }

  summary<T = TransactionSummary>(query?: Query): Promise<T> {
    return this.account.get<T>('/transactions/summary', query);
  }

  get<T = TransactionDetail>(transactionId: string): Promise<T> {
    return this.account.get<T>(`/transactions/${encodeURIComponent(transactionId)}`);
  }

  sync<T = LedgerSync>(): Promise<T> {
    return this.account.post<T>('/transactions/sync');
  }

  export(query: Query, into: string): Promise<string> {
    return this.account.download('/transactions/export', query, into);
  }
}

export class Documents {
  readonly account: HevnAccount;

  constructor(account: HevnAccount) {
    this.account = account;
  }

  upload<T = unknown>(body: Record<string, unknown>, options: { idempotencyKey?: string } = {}): Promise<T> {
    return this.account.post<T>('/documents', body, options);
  }

  content<T = unknown>(documentId: string, body: Record<string, unknown>, options: { idempotencyKey?: string } = {}): Promise<T> {
    return this.account.put<T>(`/documents/${encodeURIComponent(documentId)}/content`, body, options);
  }
}

export class Catalog {
  readonly hevn: Hevn;

  constructor(hevn: Hevn) {
    this.hevn = hevn;
  }

  chains<T = ChainList>(): Promise<T> {
    return this.hevn.get<T>('/chains');
  }

  rate<T = Rate>(from: string, to: string): Promise<T> {
    return this.hevn.get<T>('/rates', { from, to });
  }
}

/** The emulation routes of the sandbox; production answers 404. */
export class Sandbox {
  readonly account: HevnAccount;

  constructor(account: HevnAccount) {
    this.account = account;
  }

  treasury<T = SandboxTreasury>(): Promise<T> {
    return this.account.get<T>('/sandbox/treasury');
  }

  /**
   * With `bankId`: a bank transfer into that virtual account, landing on the account its details were opened for.
   * Without it: a faucet transfer to the main wallet, or to the sub account in `accountId`. An answer still
   * `submitted` is repeated with the same `Idempotency-Key` until it settles.
   */
  deposit<T = SandboxCredit>(input: SandboxDepositInput, options: { idempotencyKey?: string } = {}): Promise<T> {
    return this.account.post<T>('/sandbox/deposits', input, options);
  }

  completePayin<T = SandboxCredit>(payinId: string, body: { remitter?: string } = {}, options: { idempotencyKey?: string } = {}): Promise<T> {
    return this.account.post<T>(`/sandbox/payins/${encodeURIComponent(payinId)}/complete`, body, options);
  }

  /** Plays the compliance reviewer on the client's latest KYB application: `approved`, or `rfi` / `rejected` with a comment. */
  kybStatus<T = unknown>(body: { status: 'approved' | 'rfi' | 'rejected'; comment?: string }): Promise<T> {
    return this.account.post<T>('/sandbox/kyb/status', body);
  }

  /** Moves a fiat payout as the partner bank would. Only `failed` is accepted before the funding transfer is seen on chain. */
  payoutStatus<T = SandboxPayoutMove>(
    payoutId: string,
    body: { status: Exclude<PayoutStatus, 'awaitingSignature'> },
    options: { idempotencyKey?: string } = {},
  ): Promise<T> {
    return this.account.post<T>(`/sandbox/payouts/${encodeURIComponent(payoutId)}/status`, body, options);
  }
}
