import {
  Decimal,
  ENVIRONMENTS,
  HexCheck,
  Hevn,
  HevnApiError,
  IntentRefused,
  TOKENS,
  pollUntil,
  type AccountId,
  type AccountKey,
  type AuthorizationKind,
  type Client,
  type CoSignExpectation,
  type Contact,
  type ContactCapabilityOption,
  type Fetch,
  type Hex,
  type HevnOptions,
  type MoneyAmount,
  type Page,
  type Payin,
  type PayinInstructions,
  type PayoutPreview,
  type Rail,
  type SandboxCredit,
  type SwapQuote,
  type Transaction,
} from '@hevn/dapi-sdk';

import { Money } from './money.ts';

export type AccountRef = AccountKey | AccountId;

export interface AccountRow {
  ref: AccountRef;
  kind: 'main' | 'sub' | 'external';
  token: string;
  label: string;
  address: string | null;
  balance: MoneyAmount;
  usd?: MoneyAmount;
}

export interface Listing<Item> {
  items: Item[];
  truncated: boolean;
}

export interface Holdings {
  profile: Client;
  totalUsd: MoneyAmount;
  accounts: AccountRow[];
  truncated: boolean;
}

export type Transfer =
  | { kind: 'move'; source: AccountRow; destination: AccountRow; amount: MoneyAmount; quote: SwapQuote }
  | {
      kind: 'payout';
      source: AccountRow;
      contact: Contact;
      amount: MoneyAmount;
      option?: ContactCapabilityOption;
      bank?: Rail;
      estimate?: PayoutPreview;
      paymentReference?: string;
      purpose?: string;
    };

export type TransferRequest =
  | { kind: 'move'; source: AccountRow; destination: AccountRow; amount: MoneyAmount }
  | {
      kind: 'payout';
      source: AccountRow;
      contact: Contact;
      amount: MoneyAmount;
      option?: ContactCapabilityOption;
      bank?: Rail;
      paymentReference?: string;
      purpose?: string;
    };

export interface Sent {
  kind: Transfer['kind'];
  id: string;
  status: string;
  authorization: AuthorizationKind | 'none';
  transactionHash?: string | null;
  failure?: string | null;
  mismatch?: string;
}

export interface PayinDraft {
  destination: AccountRow;
  amount: MoneyAmount;
  currency: string;
  rail?: string;
  originChainId?: string;
}

export interface PayinTicket {
  payin: Payin;
  instructions: PayinInstructions;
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

export class SendFailure extends Error {
  override name = 'SendFailure';
  readonly reason: unknown;
  readonly signaturePosted: boolean;

  constructor(reason: unknown, signaturePosted: boolean) {
    super(Failure.line(reason));
    this.reason = reason;
    this.signaturePosted = signaturePosted;
  }
}

export class Failure {
  static readonly HUMAN: Record<string, string> = {
    payout_bank_required: 'A bank payout from this account must go through a bank account opened on it',
    payout_bank_mismatch: 'That bank account belongs to another of your accounts and cannot pay from this one',
  };

  static line(error: unknown): string {
    if (error instanceof SendFailure) return error.message;
    if (error instanceof IntentRefused) {
      const reason = error.code === 'wrong_environment' ? 'The approval belongs to another environment. Nothing was signed.' : error.message;
      return `Refused to sign (${error.code}): ${reason}`;
    }
    if (error instanceof HevnApiError) {
      const text = Failure.HUMAN[error.code] ?? error.message.replace(/^\d+ [a-z0-9_]+:?\s*/i, '');
      return `${text || 'The request was refused'} (${error.code}, HTTP ${error.status})`;
    }
    return error instanceof Error ? error.message : String(error);
  }
}

export class Wire {
  posted = 0;
  readonly fetch: Fetch;

  constructor(inner: Fetch = fetch) {
    this.fetch = (input, init) => {
      if (new URL(String(input instanceof Request ? input.url : input)).pathname.endsWith('/confirm')) this.posted += 1;
      return inner(input, init);
    };
  }
}

export interface DeskOptions extends HevnOptions {
  overrides?: string[];
  confirmDeadlineMs?: number;
}

export class Desk {
  static readonly SPENDABLE = new Set<string>(['USDC', 'EURC', 'RD', 'USDC_ARB']);
  static readonly PAGE = 50;
  static readonly MAX_PAGES = 10;
  static readonly PRODUCTION_HOST = new URL(ENVIRONMENTS.production.apiUrl).host;

  readonly hevn: Hevn;
  readonly signatures: Wire;
  readonly overrides: string[];
  readonly confirmDeadlineMs?: number;

  constructor(options: DeskOptions) {
    this.signatures = new Wire(options.fetch);
    this.hevn = new Hevn({ ...options, fetch: this.signatures.fetch });
    this.overrides = options.overrides ?? [];
    this.confirmDeadlineMs = options.confirmDeadlineMs;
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

  static direct(source: AccountRow, contact: Contact): Hex | undefined {
    return contact.crypto?.chain === 'base' && contact.crypto.token === source.token ? Desk.address(contact.crypto.address) : undefined;
  }

  static paysTo(transfer: Transfer | TransferRequest): Hex | undefined {
    if (transfer.kind === 'payout') return Desk.direct(transfer.source, transfer.contact);
    return Desk.sameToken(transfer.source, transfer.destination) ? Desk.address(transfer.destination.address) : undefined;
  }

  static exactDebit(transfer: Transfer): boolean {
    return transfer.source.kind === 'sub' || Desk.paysTo(transfer) !== undefined;
  }

  static fees(estimate: PayoutPreview): MoneyAmount {
    return Money.sum([estimate.feeAmount ?? '0', estimate.fixedFee ?? '0']);
  }

  static expectation(transfer: Transfer): CoSignExpectation {
    const { source, amount } = transfer;
    const wallet = Desk.address(source.address);
    const exact = Desk.exactDebit(transfer);
    const expect: CoSignExpectation = {
      debit: TOKENS[source.token] ? { token: source.token, amount, from: wallet, address: Desk.paysTo(transfer) } : undefined,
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
            minToAmount: quote.minimumToAmount ?? quote.toAmount,
            maxFeeAmount: quote.feeAmount,
          };
      return expect;
    }
    const { estimate } = transfer;
    expect.quote = {
      fromAmount: amount,
      sourceAccount: source.kind === 'main' ? (source.ref as AccountKey) : undefined,
      toAmount: estimate ? undefined : amount,
      toCurrency: estimate?.toCurrency,
      minToAmount: estimate?.toAmount,
      maxFeeAmount: estimate ? Desk.fees(estimate) : '0',
    };
    return expect;
  }

  get production(): boolean {
    return this.hevn.environment.name === 'production' || this.host === Desk.PRODUCTION_HOST;
  }

  get email(): string {
    return this.hevn.session.email;
  }

  get host(): string {
    return new URL(this.hevn.environment.apiUrl).host;
  }

  async holdings(): Promise<Holdings> {
    const { own } = this.hevn;
    const [profile, balance, listed] = await Promise.all([
      own.profile(),
      own.balance(),
      this.pages((cursor) => own.accounts.list({ limit: Desk.PAGE, cursor })),
    ]);
    const wallet = profile.baseSmartWallet ?? balance.baseSmartWallet ?? null;
    const main: AccountRow[] = balance.accounts
      .filter((entry) => !entry.accountId)
      .map((entry) => ({
        ref: entry.account,
        kind: 'main',
        token: entry.account,
        label: 'Main account',
        address: wallet,
        balance: entry.balance,
        usd: entry.usdValue,
      }));
    const rest: AccountRow[] = listed.items.map((account) => ({
      ref: account.accountId,
      kind: account.kind,
      token: account.asset,
      label: account.label || 'Sub account',
      address: account.address,
      balance: account.balance,
      usd: balance.accounts.find((entry) => entry.accountId === account.accountId)?.usdValue,
    }));
    return { profile, totalUsd: balance.totalUsd, accounts: [...main, ...rest], truncated: listed.truncated };
  }

  contacts(): Promise<Listing<Contact>> {
    return this.pages((cursor) => this.hevn.own.contacts.list({ limit: Desk.PAGE, cursor }));
  }

  async bankDetails(account: AccountRow): Promise<Rail[]> {
    const { banks } = this.hevn.own;
    const { rails } = await banks.list();
    if (account.kind === 'main') return rails.filter((rail) => rail.supportedAccounts.includes(account.ref as AccountKey));
    const products = [...new Set(rails.filter((rail) => rail.supportedAccounts.includes(account.token as AccountKey)).map((rail) => rail.product))];
    const read = await Promise.allSettled(products.map((product) => banks.get(product, { accountId: account.ref as AccountId })));
    return read.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
  }

  requestBankDetails(account: AccountRow, product: string, idempotencyKey: string): Promise<Rail> {
    const accountId = account.kind === 'main' ? undefined : (account.ref as AccountId);
    return this.hevn.own.banks.open({ product, accountId }, { idempotencyKey });
  }

  async price(request: TransferRequest): Promise<Transfer> {
    const { own } = this.hevn;
    if (request.kind === 'move') {
      const { quote } = await own.swaps.preview({ sourceAccount: request.source.ref, destinationAccount: request.destination.ref, amount: request.amount });
      return { ...request, quote };
    }
    if (Desk.paysTo(request)) return request;
    if (!request.option) throw new Error('This recipient has no payment method to price');
    return { ...request, estimate: await own.payouts.preview(request.option.method, request.amount) };
  }

  async send(transfer: Transfer, idempotencyKey: string): Promise<Sent> {
    const { own } = this.hevn;
    const { source, amount } = transfer;
    const expect = Desk.expectation(transfer);
    const options = { idempotencyKey, deadlineMs: this.confirmDeadlineMs };
    const before = this.signatures.posted;
    try {
      const { prepared, receipt } =
        transfer.kind === 'move'
          ? await own.swaps.send({ sourceAccount: source.ref, destinationAccount: transfer.destination.ref, amount }, expect, options)
          : await own.payouts.send(
              {
                contactId: transfer.contact.id,
                amount,
                sourceAccount: source.ref,
                bankId: transfer.bank?.id ?? undefined,
                paymentReference: transfer.paymentReference || undefined,
                purpose: transfer.purpose || undefined,
              },
              expect,
              options,
            );
      const sent: Sent = {
        kind: transfer.kind,
        id: prepared.id,
        status: receipt.status,
        authorization: prepared.approval ? prepared.authorization : 'none',
        transactionHash: receipt.transactionHash,
        failure: receipt.failure?.code,
      };
      if (!prepared.approval && expect.quote) {
        try {
          this.hevn.verifier.quote(prepared.quote, { fromAmount: expect.quote.fromAmount, sourceAccount: expect.quote.sourceAccount });
        } catch (error) {
          sent.mismatch = error instanceof Error ? error.message.replace(' Nothing was signed.', '') : String(error);
        }
      }
      return sent;
    } catch (error) {
      throw new SendFailure(error, this.signatures.posted > before);
    }
  }

  async track(sent: Sent): Promise<Sent> {
    const { own } = this.hevn;
    const read = sent.kind === 'move' ? await own.swaps.get(sent.id) : await own.payouts.get(sent.id);
    return { ...sent, status: read.status, transactionHash: read.transactionHash ?? sent.transactionHash, failure: read.failure?.code ?? sent.failure };
  }

  async payin(draft: PayinDraft, idempotencyKey: string): Promise<PayinTicket> {
    const { payins } = this.hevn.own;
    const payin = await payins.create(
      { amount: draft.amount, currency: draft.currency, rail: draft.rail, originChainId: draft.originChainId, destinationAccount: draft.destination.ref },
      { idempotencyKey },
    );
    const instructions = await payins.instructions(payin.id, {}, { idempotencyKey: `${idempotencyKey}:instructions` });
    return { payin, instructions };
  }

  faucet(account: AccountRow, amount: MoneyAmount, idempotencyKey: string): Promise<SandboxCredit> {
    const input =
      account.kind === 'main' ? { amount, token: account.ref as 'USDC' | 'EURC' | 'RD' | 'USDC_ARB' } : { amount, accountId: account.ref as AccountId };
    return this.settled(() => this.sandbox().deposit(input, { idempotencyKey }));
  }

  async payoutBanks(source: AccountRow): Promise<Rail[]> {
    const opened = source.kind === 'main' ? (await this.hevn.own.banks.list()).rails.filter((rail) => !rail.accountId) : await this.bankDetails(source);
    return opened.filter((rail) => rail.status === 'active' && rail.id);
  }

  verify(): Promise<unknown> {
    return this.sandbox().kybStatus({ status: 'approved' });
  }

  wire(bankId: string, input: { amount: MoneyAmount; remitter: string; paymentReference: string }, idempotencyKey: string): Promise<SandboxCredit> {
    return this.settled(() => this.sandbox().deposit({ bankId, ...input }, { idempotencyKey }));
  }

  completePayin(payinId: string, idempotencyKey: string): Promise<SandboxCredit> {
    return this.settled(() => this.sandbox().completePayin(payinId, {}, { idempotencyKey }));
  }

  private sandbox() {
    if (this.production) throw new Error('Sandbox tools do not exist in production');
    return this.hevn.own.sandbox;
  }

  private settled(send: () => Promise<SandboxCredit>): Promise<SandboxCredit> {
    return pollUntil(send, (credit) => credit.status !== 'submitted', { deadlineMs: 90_000 });
  }

  private async pages<Item>(read: (cursor?: string) => Promise<Page<Item>>): Promise<Listing<Item>> {
    const items: Item[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < Desk.MAX_PAGES; page += 1) {
      const answer = await read(cursor);
      items.push(...answer.items);
      cursor = answer.nextCursor ?? undefined;
      if (!cursor) return { items, truncated: false };
    }
    return { items, truncated: true };
  }
}
