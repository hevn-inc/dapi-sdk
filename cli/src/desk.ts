import {
  Decimal,
  ENVIRONMENTS,
  HexCheck,
  Hevn,
  HevnApiError,
  IntentRefused,
  type AccountId,
  type Bank,
  type CapabilityOption,
  type Contact,
  type ContactCapabilities,
  type Expectation,
  type Hex,
  type HevnOptions,
  type MoneyAmount,
  type PayinInstructions,
  type PayoutQuote,
  type PayoutSubmission,
  type Quote,
  type SandboxTransfer,
  type Submission,
  type SwapQuoteInput,
  type SwapQuote,
  type Transaction,
  type User,
  type WalletToken,
} from '@hevn/dapi-sdk';

import { Money } from './money.ts';

export type AccountRef = WalletToken | AccountId;

export interface AccountRow {
  ref: AccountRef;
  kind: 'main' | 'sub' | 'external' | 'bank';
  token: string;
  label: string;
  address: string | null;
  balance: string;
  usd?: string;
}

export interface Listing<Item> {
  items: Item[];
  truncated: boolean;
}

export interface Profile {
  id: string;
  name: string | null;
  email: string | null;
  status: string;
  baseSmartWallet: string | null;
  verifiedAt: string | null;
  transferPolicy?: Record<string, unknown> | null;
}

export interface Holdings {
  profile: Profile;
  totalUsd: string;
  accounts: AccountRow[];
  truncated: boolean;
}

export type Rail = Bank & { opened: boolean; supportedAccounts: string[] };

export interface RouteOption extends CapabilityOption {
  bankId?: string;
  method: string;
  currency: string;
  minAmount: number;
  maxAmount?: number | null;
  memoRequired: boolean;
  purposeRequired: boolean;
  documentsRequired: boolean;
  blockers?: { code: string; message?: string }[];
}

export interface Estimate {
  feeAmount: string | null;
  fixedFee: string | null;
  toAmount: string;
  toCurrency: string;
}

export interface BankRoute {
  bankId: string;
  label: string;
}

export type TransferRequest =
  | { kind: 'move'; source: AccountRow; destination: AccountRow; amount: string }
  | {
      kind: 'payout';
      source: AccountRow;
      contact: Contact;
      amount: string;
      option?: RouteOption;
      bank?: BankRoute;
      paymentReference?: string;
      purpose?: string;
    };

export type Transfer =
  | (Extract<TransferRequest, { kind: 'move' }> & { quote: SwapQuote })
  | (Extract<TransferRequest, { kind: 'payout' }> & { estimate?: Estimate });

export interface Order {
  transfer: Transfer;
  idempotencyKey: string;
}

export interface Sent {
  kind: Transfer['kind'];
  id: string;
  status: string;
  authorization: 'debit' | 'intent' | 'proposed' | 'earlier' | 'none';
  transactionHash?: string | null;
  failure?: string | null;
}

type Booked =
  | { kind: 'payout'; quote: PayoutQuote; submission: PayoutSubmission }
  | { kind: 'move'; input: SwapQuoteInput; quote: SwapQuote; submission: Submission };

export type SendResult = { outcome: 'done'; sent: Sent } | { outcome: 'unsigned' | 'unknown'; error: unknown };

export interface PayinDraft {
  destination: AccountRow;
  amount: string;
  currency: string;
  rail?: string;
  originChainId?: string;
}

export interface PayinTicket {
  payin: { id: string; status: string; quote: Quote };
  instructions: PayinInstructions & { address?: string | null; chainId?: string | null; memo?: string | null };
}

export interface KybView {
  status?: string;
  missing?: string[];
  application?: { status: string; comment?: string | null; submittedAt: string } | null;
}

export class Amount {
  static readonly PATTERN = /^\d+(\.\d{1,6})?$/;

  static problem(text: string, balance?: MoneyAmount): string | null {
    if (!Amount.PATTERN.test(text)) return 'Enter a positive amount with up to 6 decimals, like 25.00';
    if (Decimal.compare(text, '0') <= 0) return 'The amount must be greater than zero';
    if (balance !== undefined && Decimal.compare(text, balance) > 0) return `The account holds only ${Money.show(balance)}`;
    return null;
  }
}

export class Failure {
  static readonly HUMAN: Record<string, (details: Record<string, unknown>) => string> = {
    payout_bank_required: () => 'A payout to a bank recipient must name the bank account it goes through',
    signing_key_signature_required: () => 'This payment needs a signature from your signing key',
    signing_key_refused: () => 'HEVN refused the signing key: it is removed, unknown, or this machine is not on its allowed IPs',
    signer_not_attached: () => 'Signing keys cannot sign payouts yet: enable them under Settings → Agent Controls → Signing keys',
    quote_expired: () => 'The price expired before it was signed; price it again',
    payout_bank_mismatch: () => 'That bank account was opened on another of your accounts and cannot pay from this one',
    sandbox_faucet_balance_too_high: (details) =>
      `The faucet tops up only while your accounts hold less than ${details.threshold ?? 1} ${details.token ?? 'of the token'} together`,
    insufficient_scope: (details) => `The API key lacks ${String(details.missingScopes ?? 'a scope')}`,
    idempotency_key_reused: () => 'This request key already names another request',
    account_not_found: () => 'That account does not exist or is not yours',
  };

  static line(error: unknown): string {
    if (error instanceof IntentRefused) {
      const reason = error.code === 'wrong_environment' ? 'The approval belongs to another environment. Nothing was signed.' : error.message;
      return `Refused to sign (${error.code}): ${reason}`;
    }
    if (error instanceof HevnApiError) {
      const text = Failure.HUMAN[error.code]?.(error.details) ?? error.message.replace(/^\d+ [a-z0-9_]+:?\s*/i, '');
      const again = error.details.retryable === true ? ' The same request can be retried.' : '';
      return `${text || 'The request was refused'}${again} (${error.code}, HTTP ${error.status})`;
    }
    return error instanceof Error ? error.message : String(error);
  }
}

export interface DeskOptions extends HevnOptions {
  overrides?: string[];
  confirmDeadlineMs?: number;
}

export class Desk {
  static readonly SPENDABLE = new Set<string>(['USDC', 'EURC', 'RD']);
  static readonly PAGE = 50;
  static readonly MAX_PAGES = 10;
  static readonly SETTLING = new Set(['submitted', 'unconfirmed', 'pending', 'incomplete', 'confirming', 'pending_deposit', 'awaiting_funds', 'processing']);
  static readonly CONFIRM_DEADLINE_MS = 20_000;
  static readonly PRODUCTION_HOST = new URL(ENVIRONMENTS.production.apiUrl).host;
  static readonly KINDS: Record<string, AccountRow['kind']> = { base_smart_wallet: 'main', sub: 'sub', external: 'external', fdic: 'bank' };

  readonly hevn: Hevn;
  readonly overrides: string[];
  readonly confirmDeadlineMs: number;
  readonly signed = new Set<string>();
  pending: Order | null = null;
  identity = '';
  readonly #booked = new Map<string, Booked>();
  #submits = 0;

  constructor(options: DeskOptions) {
    const inner = options.fetch ?? fetch;
    this.hevn = new Hevn({
      ...options,
      fetch: (input, init) => {
        if (new URL(String(input instanceof Request ? input.url : input)).pathname.endsWith('/signing/submit')) this.#submits += 1;
        return inner(input, init);
      },
    });
    this.overrides = options.overrides ?? [];
    this.confirmDeadlineMs = options.confirmDeadlineMs ?? Desk.CONFIRM_DEADLINE_MS;
  }

  static state(status: string): string {
    if (status === 'confirmed' || status === 'completed') return 'settled';
    return Desk.SETTLING.has(status) ? 'submitted' : status;
  }

  static address(value: string | null | undefined): Hex | undefined {
    return HexCheck.isAddress(value) ? value : undefined;
  }

  static sameToken(source: AccountRow, destination: AccountRow): boolean {
    return source.kind === 'sub' || destination.kind === 'sub';
  }

  static sources(accounts: AccountRow[]): AccountRow[] {
    return accounts.filter((row) => row.kind === 'sub' || (row.kind === 'main' && Desk.SPENDABLE.has(row.token)));
  }

  static destinations(accounts: AccountRow[], source: AccountRow): AccountRow[] {
    return Desk.sources(accounts).filter((row) => row.ref !== source.ref && (row.token === source.token || !Desk.sameToken(source, row)));
  }

  static paysTo(transfer: TransferRequest): Hex | undefined {
    if (transfer.kind === 'move') return Desk.sameToken(transfer.source, transfer.destination) ? Desk.address(transfer.destination.address) : undefined;
    const { crypto } = transfer.contact;
    return crypto?.chain === 'base' && crypto.token === transfer.source.token ? Desk.address(crypto.address) : undefined;
  }

  static exactDebit(transfer: TransferRequest): boolean {
    return transfer.source.kind === 'sub' || Desk.paysTo(transfer) !== undefined;
  }

  static fees(estimate: Estimate): string {
    return Money.sum([estimate.feeAmount ?? '0', estimate.fixedFee ?? '0']);
  }

  static bankLabel(rail: Rail): string {
    return `${rail.product.toUpperCase()} · ${rail.method} · ${rail.currency} · ${rail.id ?? 'not active'}`;
  }

  static summary(order: Order): string {
    const { transfer } = order;
    const to = transfer.kind === 'payout' ? transfer.contact.name : `${transfer.destination.label} (${transfer.destination.token})`;
    return `${Money.show(transfer.amount)} ${transfer.source.token} from ${transfer.source.label} to ${to}`;
  }

  static side(row: AccountRow): 'hevn' | AccountId {
    return row.kind === 'main' ? 'hevn' : row.ref;
  }

  static expectation(transfer: Transfer): Expectation {
    const { source, amount } = transfer;
    const wallet = Desk.address(source.address);
    const exact = Desk.exactDebit(transfer);
    const token = Desk.SPENDABLE.has(source.token) ? (source.token as WalletToken) : undefined;
    const expect: Expectation = {
      debit: { token, from: wallet, address: Desk.paysTo(transfer), ...(exact ? { amount } : {}) },
      intent: !exact && wallet ? { smartWallet: wallet } : undefined,
      allow: exact ? ['debit'] : undefined,
    };
    if (transfer.kind === 'move') {
      const { quote } = transfer;
      expect.quote = Desk.sameToken(source, transfer.destination)
        ? { fromAmount: amount, toAmount: amount }
        : {
            fromAmount: amount,
            fromCurrency: quote.fromCurrency,
            toCurrency: quote.toCurrency,
            minToAmount: quote.minToAmount ?? quote.toAmount,
            maxFeeAmount: quote.feeAmount ?? undefined,
          };
      return expect;
    }
    const { estimate } = transfer;
    expect.quote = {
      fromAmount: amount,
      toCurrency: estimate?.toCurrency,
      minToAmount: estimate?.toAmount,
      maxFeeAmount: estimate ? Desk.fees(estimate) : undefined,
    };
    return expect;
  }

  static row(
    account: { id: string; account: string; assetCode: string; balance: number; address: string | null; label: string | null },
    wallet: string | null,
  ): AccountRow {
    const [kind, token = account.assetCode] = account.account.split('/');
    const resolved = Desk.KINDS[kind ?? ''] ?? 'external';
    const ref = resolved === 'main' ? (token as WalletToken) : resolved === 'bank' ? `FDIC_${token}` : account.id;
    const label =
      resolved === 'main' ? 'Main account' : resolved === 'bank' ? 'Bank balance' : account.label || (resolved === 'sub' ? 'Sub account' : 'External account');
    return { ref, kind: resolved, token, label, address: resolved === 'main' ? wallet : account.address, balance: String(account.balance) };
  }

  get production(): boolean {
    return this.hevn.environment.name === 'production' || this.host === Desk.PRODUCTION_HOST;
  }

  get email(): string {
    return this.identity;
  }

  get host(): string {
    return new URL(this.hevn.environment.apiUrl).host;
  }

  farewell(): string[] {
    if (!this.pending) return [];
    const state = this.signed.has(this.pending.idempotencyKey) ? 'A signature was posted and its outcome is unknown.' : 'It was still being prepared.';
    return [
      `An unresolved payment was left open: ${Desk.summary(this.pending)}. ${state}`,
      `Request key: ${this.pending.idempotencyKey}`,
      'Check Activity before sending it again.',
    ];
  }

  static profile(user: User, wallet: string | null): Profile {
    return {
      id: user.id,
      name: user.name,
      email: user.email,
      status: user.verifiedAt ? 'verified' : 'unverified',
      baseSmartWallet: wallet,
      verifiedAt: user.verifiedAt,
      transferPolicy: (user.transferPolicy as Record<string, unknown> | null | undefined) ?? null,
    };
  }

  async profile(): Promise<Profile> {
    const { own } = this.hevn;
    const [user, balance] = await Promise.all([own.profile<User>(), own.balance()]);
    this.identity = user.email;
    return Desk.profile(user, balance.wallets?.find((entry) => entry.walletType === 'base-aa-wallet')?.accountId ?? null);
  }

  async kyb(): Promise<KybView> {
    const read = await this.hevn.own.kyb.read<{ kybStatus?: string; missingFields?: string[]; application?: KybView['application'] }>();
    return { status: read.kybStatus, missing: read.missingFields, application: read.application ?? null };
  }

  async holdings(): Promise<Holdings> {
    const { own } = this.hevn;
    const [user, balance] = await Promise.all([own.profile<User>(), own.balance()]);
    const wallet = balance.wallets?.find((entry) => entry.walletType === 'base-aa-wallet')?.accountId ?? null;
    this.identity = user.email;
    const accounts = balance.accounts.map((account) => {
      const row = Desk.row(account, wallet);
      const usd = balance.wallets?.filter((entry) => entry.walletType === 'base-aa-wallet' && entry.balanceByToken[row.token] !== undefined);
      return row.kind === 'main' && usd?.length ? { ...row, usd: String(usd.reduce((sum, entry) => sum + entry.balanceUsd, 0)) } : row;
    });
    const rates = new Map(
      accounts.filter((row) => row.usd !== undefined && Number(row.balance) > 0).map((row) => [row.token, Number(row.usd) / Number(row.balance)] as const),
    );
    const usdOf = (row: AccountRow) => {
      if (row.usd !== undefined) return String(row.usd);
      if (row.token === 'USDC' || row.token === 'USD') return row.balance;
      const rate = rates.get(row.token);
      return rate === undefined ? '0' : (Number(row.balance) * rate).toFixed(2);
    };
    const totalUsd = Money.sum(accounts.map(usdOf));
    return { profile: Desk.profile(user, wallet), totalUsd, accounts, truncated: false };
  }

  async activity(account?: AccountRow, limit = Desk.PAGE): Promise<Transaction[]> {
    const accountId = account && (account.kind === 'sub' || account.kind === 'external') ? account.ref : undefined;
    return (await this.hevn.own.transactions.list({ limit, offset: 0, accountId })).transactions;
  }

  async contacts(): Promise<Listing<Contact>> {
    const items: Contact[] = [];
    for (let page = 0; page < Desk.MAX_PAGES; page += 1) {
      const { contacts, total } = await this.hevn.own.contacts.list({ limit: Desk.PAGE, offset: page * Desk.PAGE });
      items.push(...contacts);
      if (contacts.length < Desk.PAGE || items.length >= total) return { items, truncated: false };
    }
    return { items, truncated: true };
  }

  async routes(contact: Contact, amount: string): Promise<{ capabilities: ContactCapabilities; options: RouteOption[] }> {
    const capabilities = await this.hevn.own.payouts.capabilities(contact.id, { amount });
    const required = (rules: unknown) => (rules as { required?: boolean } | null | undefined)?.required === true;
    const options = capabilities.options.map(
      (option): RouteOption => ({
        ...option,
        bankId: option.bankAccountId ?? undefined,
        method: String(option.method ?? 'transfer'),
        currency: String(option.currency ?? ''),
        minAmount: Number(option.minAmount ?? 0),
        maxAmount: option.maxAmount == null ? null : Number(option.maxAmount),
        memoRequired: required(option.memo),
        purposeRequired: required(option.purpose),
        documentsRequired: required(option.documents),
        blockers: (option.blockers as RouteOption['blockers']) ?? [],
      }),
    );
    return { capabilities, options };
  }

  async banks(account: AccountRow): Promise<Rail[]> {
    const { banks, allOptions } = await this.hevn.own.banks.list();
    const accountId = account.kind === 'main' ? null : account.ref;
    const supported = (bank: Bank) => ((bank.supportedAccounts as string[] | undefined) ?? []).includes(account.token);
    const opened = banks
      .filter((bank) => (bank.accountId ?? null) === accountId)
      .map((bank): Rail => ({ ...bank, opened: true, supportedAccounts: (bank.supportedAccounts as string[]) ?? [] }));
    const offered = allOptions
      .filter((bank) => (account.kind === 'main' || supported(bank)) && !opened.some((mine) => mine.product === bank.product))
      .map(
        (bank): Rail => ({
          ...bank,
          opened: false,
          status: 'not requested',
          id: null,
          accountId,
          requisites: null,
          blockers: [],
          supportedAccounts: (bank.supportedAccounts as string[]) ?? [],
        }),
      );
    return [...opened, ...offered];
  }

  async requestBankDetails(account: AccountRow, product: string): Promise<Rail> {
    const accountId = account.kind === 'main' ? undefined : account.ref;
    const requested = await this.hevn.own.banks.open({ product, accountId });
    const bank = requested.bank;
    const base =
      bank ??
      ({
        id: null,
        product,
        rail: product,
        currency: '',
        method: '',
        status: 'preparing',
        accountId: accountId ?? null,
        requisites: null,
        feeBps: '0',
        blockers: [],
      } as Bank);
    return {
      ...base,
      blockers: requested.blockers.length ? requested.blockers : base.blockers,
      opened: true,
      supportedAccounts: (base.supportedAccounts as string[]) ?? [],
    };
  }

  async price(request: TransferRequest): Promise<Transfer> {
    const { own } = this.hevn;
    if (request.kind === 'move') {
      const quote = await own.swaps.quote({
        from: Desk.side(request.source),
        to: Desk.side(request.destination),
        fromToken: request.source.kind === 'main' ? (request.source.token as WalletToken) : undefined,
        toToken: request.destination.kind === 'main' ? (request.destination.token as WalletToken) : undefined,
        amount: Number(request.amount),
      });
      return { ...request, quote };
    }
    if (Desk.paysTo(request)) return request;
    if (!request.option) throw new Error('This recipient has no payment method to price');
    const estimate = await own.payouts.estimate({
      amount: Number(request.amount),
      rail: String(request.option.rail ?? request.option.method),
      sourceAccount: request.source.kind === 'main' ? (request.source.token as WalletToken) : undefined,
    });
    return {
      ...request,
      estimate: {
        feeAmount: estimate.fee == null ? null : String(estimate.fee),
        fixedFee: estimate.fixedFee == null ? null : String(estimate.fixedFee),
        toAmount: String(estimate.amountTo),
        toCurrency: estimate.currencyTo,
      },
    };
  }

  static swapInput(transfer: Extract<Transfer, { kind: 'move' }>): SwapQuoteInput {
    const { source, destination, amount } = transfer;
    return {
      from: Desk.side(source),
      to: Desk.side(destination),
      fromToken: source.kind === 'main' ? (source.token as WalletToken) : undefined,
      toToken: destination.kind === 'main' ? (destination.token as WalletToken) : undefined,
      amount: Number(amount),
    };
  }

  private async book(transfer: Transfer, expect: Expectation): Promise<Booked> {
    const { own, verifier } = this.hevn;
    if (transfer.kind === 'move') {
      const input = Desk.swapInput(transfer);
      return { kind: 'move', input, ...(await own.swaps.book(input, expect)) };
    }
    const { quote, submission } = await own.payouts.book({
      contactId: transfer.contact.id,
      amount: Number(transfer.amount),
      sourceAccount: transfer.source.kind === 'main' ? (transfer.source.token as WalletToken) : transfer.source.ref,
      bankAccountId: transfer.bank?.bankId || undefined,
      paymentReference: transfer.paymentReference || undefined,
      purpose: transfer.purpose || undefined,
    });
    if (expect.quote) verifier.quote(quote, expect.quote);
    return { kind: 'payout', quote, submission };
  }

  async send(order: Order): Promise<SendResult> {
    const { own } = this.hevn;
    const { transfer, idempotencyKey } = order;
    const expect = Desk.expectation(transfer);
    const options = { deadlineMs: this.confirmDeadlineMs, attempts: 1 };
    const before = this.#submits;
    this.pending = order;
    try {
      let booked = this.#booked.get(idempotencyKey);
      if (!booked) {
        booked = await this.book(transfer, expect);
        this.#booked.set(idempotencyKey, booked);
      }
      const { quote, submission, receipt } =
        booked.kind === 'move'
          ? await own.swaps.fund(booked.input, booked.quote, booked.submission, expect, options)
          : await own.payouts.fund(
              booked.quote,
              booked.submission,
              transfer.source.kind === 'main' ? (transfer.source.token as WalletToken) : transfer.source.ref,
              expect,
              options,
            );
      const earlier = this.signed.has(idempotencyKey);
      const submitted = this.#submits > before;
      if (submitted) this.signed.add(idempotencyKey);
      const signedAs = submission.executionContract?.mode === 'deposit_address' ? 'debit' : 'intent';
      const sent: Sent = {
        kind: transfer.kind,
        id: quote.quoteId,
        status: Desk.state(receipt.status),
        authorization: receipt.status === 'proposed' ? 'proposed' : submitted ? signedAs : earlier ? 'earlier' : 'none',
        transactionHash: receipt.transfer?.destinationTxHash ?? receipt.transfer?.originTxHash ?? receipt.userOperationHash ?? null,
        failure: receipt.transfer?.errorMessage ?? null,
      };
      this.#booked.delete(idempotencyKey);
      this.pending = null;
      return { outcome: 'done', sent };
    } catch (error) {
      if (this.#submits > before) this.signed.add(idempotencyKey);
      if (!this.signed.has(idempotencyKey)) {
        if (error instanceof HevnApiError && (error.code === 'quote_expired' || error.status === 410)) this.#booked.delete(idempotencyKey);
        this.pending = null;
        return { outcome: 'unsigned', error };
      }
      return { outcome: 'unknown', error };
    }
  }

  async track(sent: Sent): Promise<Sent> {
    const read = await this.hevn.own.payouts.status(sent.id);
    return {
      ...sent,
      status: Desk.state(read.status),
      transactionHash: read.destinationTxHash ?? read.originTxHash ?? sent.transactionHash,
      failure: read.errorMessage ?? sent.failure,
    };
  }

  async payin(draft: PayinDraft): Promise<PayinTicket> {
    const { payins } = this.hevn.own;
    const destination = draft.destination.kind === 'main' ? (draft.destination.token as WalletToken) : draft.destination.ref;
    const quote = await payins.quote({
      amount: Number(draft.amount),
      currency: draft.currency,
      rail: draft.rail,
      originChainId: draft.originChainId,
      destinationAccount: destination,
    });
    const submitted = await payins.submit(quote.quoteId);
    const contract = submitted.executionContract;
    const instructions = submitted.paymentInstructions ?? {
      kind: 'deposit_address',
      amount: contract?.depositAmount ?? String(quote.fromAmount),
      currency: contract?.depositToken ?? quote.fromCurrency,
      paymentReference: null,
      singleUse: true,
      expiresAt: quote.expiresAt,
      requisites: null,
      qrPayload: null,
      url: null,
      message: null,
    };
    return {
      payin: { id: quote.quoteId, status: submitted.status, quote },
      instructions: { ...instructions, address: contract?.depositAddress ?? null, chainId: draft.originChainId ?? null, memo: contract?.depositMemo ?? null },
    };
  }

  verify(): Promise<unknown> {
    return this.sandbox().kybStatus({ status: 'approved' });
  }

  faucet(account: AccountRow, amount: MoneyAmount, idempotencyKey: string): Promise<SandboxTransfer> {
    const input = account.kind === 'main' ? { amount, token: account.token as WalletToken } : { amount, accountId: account.ref };
    return this.sandbox().faucet(input, { idempotencyKey });
  }

  wire(bankId: string, input: { amount: MoneyAmount; remitter: string; paymentReference: string }, idempotencyKey: string): Promise<SandboxTransfer> {
    return this.sandbox().deposit({ bankId, ...input }, { idempotencyKey });
  }

  completePayin(quoteId: string): Promise<SandboxTransfer> {
    return this.sandbox().completePayin(quoteId);
  }

  private sandbox() {
    if (this.production) throw new Error('Sandbox tools do not exist in production');
    return this.hevn.own.sandbox;
  }
}
