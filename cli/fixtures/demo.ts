import { Decimal, ENVIRONMENTS, SigningKey, TOKENS, type Environment, type Fetch, type Hex } from '@hevn/dapi-sdk';

import { messagePayload, operation, prepared } from '../../_tests/fixtures.ts';
import { Desk } from '../src/desk.ts';
import { Money } from '../src/money.ts';

export interface DemoOptions {
  production?: boolean;
  now?: () => number;
  delayMs?: number;
  readsToSettle?: number;
  confirmDeadlineMs?: number;
  unverified?: boolean;
  overrides?: string[];
}

export interface DemoCall {
  method: string;
  path: string;
  body: Record<string, unknown> | null;
  idempotencyKey?: string;
}

export type Answer = [status: number, body: unknown];
type Handler = (call: DemoCall, match: RegExpMatchArray) => Answer;

interface DemoPayment {
  id: string;
  kind: 'payouts' | 'moves';
  source: string;
  destination?: string;
  amount: string;
  token: string;
  depositAddress: string;
  counterparty: string;
  status: 'quoted' | 'submitted' | 'funded' | 'confirmed';
  reads: number;
  transactionHash: string;
}

export class DemoBackend {
  static readonly WALLET = '0x7A1c4F2b9E6d03C58a2B17e94D0f6A3c5B8e21D4';
  static readonly FUNDING = '0x3333333333333333333333333333333333333333';
  static readonly HOUR = 3_600_000;
  static readonly EMAIL = 'treasury@acme.example';

  readonly calls: DemoCall[] = [];
  readonly script: {
    quotes: Answer[];
    prepares: Answer[];
    submits: (Answer | 'drop' | 'lost')[];
    estimates: Answer[];
    mode?: 'deposit_address' | 'message_signature' | 'transaction';
    debitAmount?: string;
    quoteAmount?: string;
    capabilityBank?: string | null;
    banks: Answer[];
    accounts: Answer[];
  } = { quotes: [], prepares: [], submits: [], estimates: [], banks: [], accounts: [] };
  readonly environment: Environment;
  readonly now: () => number;
  readonly main: Record<string, string> = { USDC: '48210.55', EURC: '9120.00', RD: '2500.00' };
  readonly subs: Record<string, unknown>[];
  readonly contacts: Record<string, unknown>[];
  readonly rows: Record<string, unknown>[];
  readonly payments = new Map<string, DemoPayment>();
  readonly routes: [string, RegExp, Handler][];
  readonly options: DemoOptions;
  verified: boolean;
  #serial = 0;

  constructor(options: DemoOptions = {}) {
    this.options = options;
    this.verified = !options.unverified;
    this.now = options.now ?? Date.now;
    this.environment = options.production ? { ...ENVIRONMENTS.sandbox, name: 'production', apiUrl: ENVIRONMENTS.production.apiUrl } : ENVIRONMENTS.sandbox;
    const at = (hoursAgo: number) => new Date(this.now() - hoursAgo * DemoBackend.HOUR).toISOString();
    this.subs = [
      this.sub('acc_inv1042', 'investor-1042', 'USDC', '12480.00', '0x3f9A62c1D7b04E85a6C2f1B09d47E3a85C6b10F2'),
      this.sub('acc_inv2077', 'investor-2077', 'USDC', '3350.25', '0x91Bc07e4A2d65F38b0C9a4E17f82D6c3A5e09B47'),
      this.sub('acc_reserve', 'treasury-reserve', 'RD', '25000.00', '0xC4d82A6f09B1e7350Dc8F2a61b93E4075A6d18cE'),
    ];
    this.contacts = [
      {
        id: 'ct_ardenne',
        name: 'Ardenne Fabrication SARL',
        isExternal: true,
        createdAt: at(400),
        bank: {
          method: 'sepa',
          currency: 'EUR',
          fields: { iban: 'FR7630006000011234567890189', bic: 'BNPAFRPP' },
          holder: { type: 'business', businessName: 'Ardenne Fabrication SARL' },
          bankName: 'BNP Paribas',
        },
      },
      {
        id: 'ct_northwind',
        name: 'Northwind Logistics Inc',
        isExternal: true,
        createdAt: at(260),
        bank: {
          method: 'ach',
          currency: 'USD',
          fields: { accountNumber: '000123456789', routingNumber: '021000021' },
          holder: { type: 'business', businessName: 'Northwind Logistics Inc' },
          bankName: 'JPMorgan Chase',
        },
      },
      {
        id: 'ct_vault',
        name: 'Cold vault',
        isExternal: true,
        createdAt: at(90),
        crypto: { chain: 'base', token: 'USDC', address: '0x52e7B0a9C3d418F6a07E2b95D1c8A4f306B9e7D1' },
      },
    ];
    this.rows = [
      this.row('payin', true, '18000.00', 'Meridian Capital LLC', at(3), 'success'),
      this.row('payout', false, '4200.00', 'Ardenne Fabrication SARL', at(9), 'success', 'acc_inv1042'),
      this.row('move', false, '2500.00', 'investor-2077', at(27), 'success'),
      this.row('payin', true, '7350.00', 'On-chain deposit', at(52), 'success', 'acc_inv1042'),
      this.row('payout', false, '980.40', 'Northwind Logistics Inc', at(75), 'pending'),
      this.row('swap', false, '5000.00', 'USDC to EURC', at(120), 'success'),
      this.row('payin', true, '12500.00', 'Halden Partners', at(170), 'success'),
      this.row('payout', false, '310.00', 'Cold vault', at(220), 'failed'),
      this.row('payin', true, '2600.00', 'On-chain deposit', at(290), 'success', 'acc_inv2077'),
    ];
    this.routes = this.table();
  }

  static desk(options: DemoOptions = {}): { desk: Desk; backend: DemoBackend } {
    const backend = new DemoBackend(options);
    const desk = new Desk({
      apiKey: 'demo-api-key',
      signingKey: SigningKey.generate(),
      environment: backend.environment,
      fetch: backend.fetch,
      now: backend.now,
      confirmDeadlineMs: options.confirmDeadlineMs,
      overrides: options.overrides,
    });
    return { desk, backend };
  }

  readonly fetch: Fetch = async (input, init) => {
    const url = new URL(String(input));
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const call: DemoCall = {
      method: init?.method ?? 'GET',
      path: url.pathname.replace('/api/v1', '') + url.search,
      body: init?.body ? JSON.parse(String(init.body)) : null,
      idempotencyKey: headers['idempotency-key'],
    };
    this.calls.push(call);
    if (this.options.delayMs) await new Promise((wake) => setTimeout(wake, this.options.delayMs));
    for (const [method, pattern, handler] of this.routes) {
      const match = call.method === method ? url.pathname.replace('/api/v1', '').match(pattern) : null;
      if (!match) continue;
      const [status, body] = handler(call, match);
      return new Response(status === 204 ? null : JSON.stringify(body), { status });
    }
    return new Response(JSON.stringify(DemoBackend.refusal('not_found', `No demo route for ${call.method} ${call.path}`)), { status: 404 });
  };

  static refusal(code: string, message: string, details: Record<string, unknown> = {}) {
    return { error: { code, message, details } };
  }

  sent(path: string): DemoCall[] {
    return this.calls.filter((call) => call.method === 'POST' && call.path === path);
  }

  balanceOf(ref: string): string {
    return Number(this.subs.find((account) => account.id === ref)?.balance ?? this.main[ref] ?? 0).toFixed(2);
  }

  private sub(id: string, label: string, asset: string, balance: string, address: string) {
    const stamp = new Date(this.now() - 5 * DemoBackend.HOUR).toISOString();
    return {
      id,
      userId: 'u_acme',
      account: `sub/${asset}`,
      assetCode: asset,
      chain: 'base',
      address,
      label,
      balance: Number(balance),
      isActive: true,
      syncedAt: stamp,
    };
  }

  private row(type: string, isIncome: boolean, amount: string, name: string, time: string, status: string, accountId?: string) {
    this.#serial += 1;
    return {
      id: `tx_${String(this.#serial).padStart(4, '0')}`,
      type,
      status,
      isIncome,
      from: { amount, currency: 'USDC' },
      to: { amount, currency: 'USDC' },
      name,
      paymentReference: type === 'payout' ? 'INV-2291' : null,
      txHash: status === 'success' ? `0x${'ab12cd34'.repeat(8)}` : null,
      hasAttachments: false,
      accountId: accountId ?? null,
      time,
    };
  }

  private shift(ref: string, amount: string): void {
    const account = this.subs.find((row) => row.id === ref);
    if (account) account.balance = Number(Money.sum([String(account.balance), amount]));
    else this.main[ref] = Money.sum([this.main[ref] ?? '0', amount]);
  }

  private side(ref: unknown): string {
    return ref === undefined || ref === null || ref === 'hevn' ? 'USDC' : String(ref);
  }

  private walletOf(ref: string): Hex {
    return String(this.subs.find((account) => account.id === ref)?.address ?? DemoBackend.WALLET) as Hex;
  }

  private tokenOf(ref: string): string {
    return String(this.subs.find((account) => account.id === ref)?.assetCode ?? ref);
  }

  private bank(product: string, method: string, currency: string, opened: boolean, fields: Record<string, string>, bankName: string, accountId?: string) {
    return {
      product,
      rail: method,
      currency,
      railCurrency: 'USDC',
      method,
      status: opened ? (this.verified ? 'active' : 'preparing') : 'not requested',
      feeBps: '25',
      supportedAccounts: ['USDC'],
      supportedMethods: [method],
      id: opened ? `bnk_${product}${accountId ?? ''}` : null,
      accountId: accountId ?? null,
      requisites:
        opened && this.verified ? { fields, holder: { businessName: 'Acme Treasury Ltd' }, bankName, paymentReference: accountId ? 'ACME-1042' : null } : null,
      blockers: opened && !this.verified ? [{ code: 'kyb_required', message: 'The account is not verified yet' }] : [],
    };
  }

  private catalog(accountId?: string) {
    return [
      this.bank(
        'us',
        'ach',
        'USD',
        !accountId || accountId === 'acc_inv1042',
        { accountNumber: '9800417265', routingNumber: '084106768' },
        'Example Bank N.A.',
        accountId,
      ),
      this.bank('eu', 'sepa', 'EUR', !accountId, { iban: 'MT29CFTE28004000000000005634364', bic: 'CFTEMTM1' }, 'Example Bank Europe', accountId),
      this.bank('uk', 'ukfps', 'GBP', false, {}, '', accountId),
    ];
  }

  private banks(): Answer {
    const opened = [...this.catalog(), ...this.subs.flatMap((account) => this.catalog(String(account.id)))].filter((bank) => bank.id);
    return [
      200,
      { banks: opened, allOptions: this.catalog().map((bank) => ({ ...bank, id: null, status: 'not requested', requisites: null })), closedBanks: [] },
    ];
  }

  private bankProblem(source: string, bankId: unknown): Answer | null {
    if (!bankId) return [422, DemoBackend.refusal('payout_bank_required', 'bankAccountId is required for a payout to a bank contact')];
    const [, { banks }] = this.banks() as [number, { banks: ReturnType<DemoBackend['bank']>[] }];
    const bank = banks.find((row) => row.id === bankId);
    if (!bank || bank.status !== 'active') return [400, DemoBackend.refusal('invalid_request', 'The bank account is unknown or not active')];
    if ((bank.accountId ?? bank.railCurrency) !== source) {
      const details = {
        sourceAccount: source,
        ownerAccount: bank.accountId ? null : bank.railCurrency,
        ownerAccountId: bank.accountId,
        bankAccountId: bank.id,
      };
      return [409, DemoBackend.refusal('payout_bank_mismatch', 'The bank account belongs to another account', details)];
    }
    return null;
  }

  private swapQuote(source: string, destination: string, amount: string, fromToken?: string, toToken?: string) {
    const move = this.subs.some((account) => account.id === source || account.id === destination);
    const fee = move ? '0' : Money.portion(amount, 1, 1000);
    this.#serial += 1;
    const quoteId = `mv_demo${this.#serial}`;
    const from = fromToken ?? this.tokenOf(source);
    const to = toToken ?? this.tokenOf(destination);
    this.payments.set(quoteId, {
      id: quoteId,
      kind: 'moves',
      source,
      destination,
      amount,
      token: from,
      depositAddress: move ? this.walletOf(destination) : DemoBackend.FUNDING,
      counterparty: destination,
      status: 'quoted',
      reads: 0,
      transactionHash: `0x${String(this.#serial).padStart(4, '0')}${'9e3b7a1c'.repeat(7)}5d2f`,
    });
    return {
      quoteId,
      fromAmount: Number(amount),
      fromCurrency: from,
      toAmount: Number(Money.sum([amount, `-${fee}`])),
      toCurrency: to,
      rate: 1,
      feeAmount: Number(fee),
      feeCurrency: from,
      minToAmount: move ? null : Number(Money.sum([amount, `-${fee}`, `-${fee}`])),
      expiresAt: new Date(this.now() + 120_000).toISOString(),
      solver: move ? 'internal' : 'demo',
      estimated: !move,
      allQuotes: [],
    };
  }

  private payoutQuote(call: DemoCall): Answer {
    const scripted = this.script.quotes.shift();
    if (scripted) return scripted;
    const body = call.body ?? {};
    const source = this.side(body.sourceAccount);
    const amount = String(body.amount);
    const token = this.tokenOf(source);
    if (token !== 'USDC' && token !== 'EURC') return [409, DemoBackend.refusal('source_account_unsupported', `${token} cannot be spent in this demo`)];
    const contact = this.contacts.find((row) => row.id === body.contactId) as
      | { name: string; bank?: { currency: string }; crypto?: { address: string } }
      | undefined;
    const refused = contact?.bank ? this.bankProblem(source, body.bankAccountId) : null;
    if (refused) return refused;
    this.#serial += 1;
    const quoteId = `po_demo${this.#serial}`;
    this.payments.set(quoteId, {
      id: quoteId,
      kind: 'payouts',
      source,
      amount,
      token,
      depositAddress: contact?.crypto?.address ?? DemoBackend.FUNDING,
      counterparty: contact?.name ?? '',
      status: 'quoted',
      reads: 0,
      transactionHash: `0x${String(this.#serial).padStart(4, '0')}${'9e3b7a1c'.repeat(7)}5d2f`,
    });
    return [
      200,
      {
        quoteId,
        paymentChannel: contact?.bank ? 'iban' : 'onchain',
        fromAmount: Number(this.script.quoteAmount ?? amount),
        fromCurrency: token,
        toAmount: Number(contact?.bank ? Money.sum([amount, '-1.50']) : amount),
        toCurrency: contact?.bank?.currency ?? token,
        minToAmount: null,
        feeAmount: contact?.bank ? 1.5 : 0,
        feeCurrency: token,
        rate: 1,
        expiresAt: new Date(this.now() + 120_000).toISOString(),
        contactId: body.contactId ?? null,
        depositAddress: null,
        depositToken: token,
        recipientAddress: contact?.crypto?.address ?? null,
        paymentReference: body.paymentReference ?? null,
      },
    ];
  }

  private submit(call: DemoCall): Answer {
    const payment = this.payments.get(String(call.body?.quoteId));
    if (!payment) return [404, DemoBackend.refusal('not_found', 'No such quote')];
    if (payment.status === 'quoted') payment.status = 'submitted';
    const mode = this.script.mode ?? 'deposit_address';
    return [
      200,
      {
        status: 'pending',
        executionContract: {
          mode,
          depositAddress: mode === 'deposit_address' ? payment.depositAddress : null,
          depositMemo: null,
          depositAmount: payment.amount,
          depositToken: payment.token,
          approval: null,
          transaction: null,
          typedData:
            mode === 'message_signature'
              ? { domain: {}, types: {}, primaryType: 'Order', message: {}, digest: messagePayload().message!.digest, signingScheme: 'eip1271' }
              : null,
          requiresExecution: false,
        },
        walletFunding: null,
      },
    ];
  }

  private prepare(call: DemoCall): Answer {
    const scripted = this.script.prepares.shift();
    if (scripted) return scripted;
    const intent = (call.body?.intent ?? {}) as { quoteId?: string };
    const payment = this.payments.get(String(intent.quoteId));
    if (!payment) return [404, DemoBackend.refusal('not_found', 'No such quote')];
    if (payment.status === 'funded' || payment.status === 'confirmed')
      return [409, DemoBackend.refusal('payment_already_sent', 'This payment was already executed')];
    const expiry = Number(call.body?.requestExpiry);
    if ((this.script.mode ?? 'deposit_address') === 'message_signature') return [200, messagePayload({ expiry, wallet: DemoBackend.WALLET as Hex })];
    const token = TOKENS[payment.token]?.addresses[this.environment.chainId] ?? TOKENS.USDC!.addresses[this.environment.chainId]!;
    const op = operation({
      from: this.walletOf(payment.source),
      to: payment.depositAddress as Hex,
      token,
      amountAtomic: Decimal.toUnits(this.script.debitAmount ?? payment.amount, 6),
    });
    return [200, prepared(op, { expiry, recipient: payment.depositAddress as Hex })];
  }

  private signed(call: DemoCall): Answer {
    const scripted = this.script.submits.shift();
    if (scripted === 'drop') throw new TypeError('fetch failed');
    if (scripted && scripted !== 'lost') return scripted;
    const payment = [...this.payments.values()].find((row) => row.status === 'submitted');
    if (!payment || !call.body?.userAuthorizationSignature) return [409, DemoBackend.refusal('approval_unavailable', 'The approval was used')];
    this.fund(payment);
    if (scripted === 'lost') throw new TypeError('fetch failed');
    return [200, { status: 'submitted', userOperationHash: payment.transactionHash, quoteExecution: null }];
  }

  private fund(payment: DemoPayment): void {
    payment.status = 'funded';
    this.shift(payment.source, `-${payment.amount}`);
    if (payment.destination && payment.destination !== 'USDC') this.shift(payment.destination, payment.amount);
    const account = this.subs.some((row) => row.id === payment.source) ? payment.source : undefined;
    this.rows.unshift(
      this.row(
        payment.kind === 'payouts' ? 'payout' : 'move',
        false,
        payment.amount,
        payment.counterparty,
        new Date(this.now()).toISOString(),
        'success',
        account,
      ),
    );
  }

  private status(quoteId: string): Answer {
    const payment = this.payments.get(quoteId);
    if (!payment) return [404, DemoBackend.refusal('not_found', 'No such quote')];
    payment.reads += 1;
    if (payment.status === 'funded' && payment.reads >= (this.options.readsToSettle ?? 1)) payment.status = 'confirmed';
    const status = payment.status === 'confirmed' ? 'confirmed' : payment.status === 'funded' ? 'confirming' : 'pending';
    return [
      200,
      {
        id: `tr_${quoteId}`,
        quoteId,
        type: payment.kind === 'payouts' ? 'payout' : 'swap',
        paymentChannel: 'onchain',
        status,
        fromAmount: Number(payment.amount),
        fromCurrency: payment.token,
        toAmount: Number(payment.amount),
        toCurrency: payment.token,
        originTxHash: payment.status === 'quoted' || payment.status === 'submitted' ? null : payment.transactionHash,
        destinationTxHash: null,
        transactionId: payment.status === 'confirmed' ? 'tx_done' : null,
        depositAddress: payment.depositAddress,
        explorerUrl: null,
        errorMessage: null,
        expiresAt: null,
        createdAt: new Date(this.now()).toISOString(),
      },
    ];
  }

  private table(): [string, RegExp, Handler][] {
    const iso = () => new Date(this.now()).toISOString();
    const user = {
      id: 'u_acme7YQ2Kf',
      name: 'Acme Treasury Ltd',
      email: DemoBackend.EMAIL,
      isBusiness: true,
      verifiedAt: this.verified ? new Date(this.now() - 900 * DemoBackend.HOUR).toISOString() : null,
      transferPolicy: { allowFiat: true, allowCrypto: true, allowThirdParty: true, allowSwap: true, dualApproval: false, isFrozen: false },
    };
    const accounts = () => [
      ...Object.entries(this.main).map(([token, balance]) => ({
        id: `main_${token}`,
        userId: user.id,
        account: `base_smart_wallet/${token}`,
        assetCode: token,
        balance: Number(balance),
        isActive: true,
        syncedAt: null,
        chain: null,
        address: null,
        label: null,
      })),
      ...this.subs,
    ];
    return [
      ['GET', /^\/user$/, () => [200, user]],
      [
        'GET',
        /^\/user\/accounts$/,
        ({ path }) => [
          200,
          {
            accounts: accounts(),
            wallets: path.includes('include=wallets')
              ? Object.entries(this.main).map(([token, balance]) => ({
                  accountId: DemoBackend.WALLET,
                  chainId: 'base',
                  walletType: 'base-aa-wallet',
                  balanceUsd: Number(balance),
                  rawBalance: Money.sum([balance, '0']),
                  balanceByToken: { [token]: balance },
                  custodial: false,
                }))
              : null,
            evmAddress: null,
            privyAddress: null,
          },
        ],
      ],
      [
        'GET',
        /^\/user\/accounts\/(\w+)$/,
        (_, match) => {
          const found = this.subs.find((account) => account.id === match[1]);
          return found ? [200, found] : [404, DemoBackend.refusal('account_not_found', 'No such account')];
        },
      ],
      [
        'POST',
        /^\/user\/accounts$/,
        ({ body }) => {
          const scripted = this.script.accounts.shift();
          if (scripted) return scripted;
          const existing = this.subs.find((account) => account.label === body?.label && account.assetCode === (body?.asset ?? 'USDC'));
          if (existing) return [201, existing];
          const opened = this.sub(
            `acc_demo${this.subs.length + 1}`,
            String(body?.label),
            String(body?.asset ?? 'USDC'),
            '0.00',
            `0x${String(this.subs.length + 1).padStart(2, '0')}${'d4a7'.repeat(9)}e1`,
          );
          this.subs.push(opened);
          return [201, opened];
        },
      ],
      ['GET', /^\/banks$/, () => this.script.banks.shift() ?? this.banks()],
      [
        'POST',
        /^\/banks$/,
        ({ body }) => {
          const bank = this.catalog(body?.accountId as string | undefined).find((row) => row.product === body?.product);
          return [
            200,
            {
              product: body?.product,
              bank: bank ? { ...bank, id: `bnk_${String(body?.product)}${String(body?.accountId ?? '')}`, status: 'preparing' } : null,
              kycUrl: null,
              kycStatus: null,
              blockers: [],
            },
          ];
        },
      ],
      [
        'POST',
        /^\/moves\/quote$/,
        ({ body }) =>
          this.script.quotes.shift() ?? [
            200,
            this.swapQuote(
              this.side(body?.from),
              this.side(body?.to),
              String(body?.amount),
              body?.fromToken as string | undefined,
              body?.toToken as string | undefined,
            ),
          ],
      ],
      [
        'POST',
        /^\/payouts\/quote\/dry_run$/,
        ({ body }) =>
          this.script.estimates.shift() ?? [
            200,
            {
              amountTo: Number(Money.sum([String(body?.amount), '-1.50'])),
              currencyTo: body?.rail === 'sepa' ? 'EUR' : 'USD',
              minAmount: 5,
              fee: 0.5,
              fixedFee: 1,
              flatFee: null,
            },
          ],
      ],
      ['POST', /^\/payouts\/quote$/, (call) => this.payoutQuote(call)],
      ['POST', /^\/(?:payouts|moves)\/quote\/submit$/, (call) => this.submit(call)],
      ['POST', /^\/signing\/payload$/, (call) => this.prepare(call)],
      ['POST', /^\/signing\/submit$/, (call) => this.signed(call)],
      ['GET', /^\/transactions\/(\w+)\/status$/, (_, match) => this.status(match[1])],
      ['GET', /^\/user\/contacts$/, () => [200, { contacts: this.contacts, total: this.contacts.length }]],
      [
        'POST',
        /^\/user\/contacts$/,
        ({ body }) => {
          const contact = { id: `ct_demo${this.contacts.length + 1}`, isExternal: true, createdAt: iso(), ...body };
          this.contacts.push(contact);
          return [201, { id: contact.id }];
        },
      ],
      [
        'POST',
        /^\/payouts\/recipient\/capabilities$/,
        ({ body }) => {
          const contactId = String(body?.contactId);
          const bank = this.contacts.find((row) => row.id === contactId)?.bank as { method: string; currency: string } | undefined;
          const option = bank
            ? {
                bankAccountId: this.script.capabilityBank === undefined ? (bank.currency === 'EUR' ? 'bnk_eu' : 'bnk_us') : this.script.capabilityBank,
                method: bank.method,
                rail: bank.method,
                currency: bank.currency,
                sourceAccounts: ['USDC'],
                available: true,
                minAmount: 5,
                maxAmount: 250000,
                feeBps: '25',
                fixedFee: 1,
                memo: { supported: true, required: false },
                purpose: { supported: false, required: false },
                documents: { supported: false, required: false },
                blockers: [],
              }
            : { bankAccountId: null, method: 'onchain', currency: 'USDC', available: true, minAmount: 0.01, blockers: [] };
          return [200, { contactId, available: true, options: [option], blockers: [], recipient: {} }];
        },
      ],
      [
        'POST',
        /^\/payins\/quote$/,
        ({ body }) => {
          const amount = String(body?.amount);
          return [
            200,
            {
              quoteId: 'pi_demo1',
              fromAmount: Number(amount),
              fromCurrency: body?.currency,
              toAmount: Number(Money.sum([amount, '-0.75'])),
              toCurrency: 'USDC',
              feeAmount: 0.75,
              feeCurrency: body?.currency,
              minToAmount: null,
              rate: 1,
              expiresAt: null,
            },
          ];
        },
      ],
      [
        'POST',
        /^\/payins\/quote\/submit$/,
        () => [
          200,
          {
            status: 'awaiting_deposit',
            executionContract: null,
            paymentInstructions: {
              kind: 'bank',
              amount: '250.00',
              currency: 'EUR',
              paymentReference: 'HVN-88213',
              singleUse: true,
              expiresAt: null,
              requisites: { fields: { iban: 'MT29CFTE28004000000000005634364', bic: 'CFTEMTM1' }, holder: {}, bankName: 'Example Bank Europe' },
              qrPayload: null,
              url: null,
              message: null,
            },
          },
        ],
      ],
      [
        'GET',
        /^\/transactions$/,
        ({ path }) => {
          const query = new URLSearchParams(path.split('?')[1]);
          const needle = query.get('q')?.toLowerCase();
          const matching = this.rows.filter(
            (row) =>
              (!query.get('accountId') || row.accountId === query.get('accountId')) &&
              (!query.get('incomeOnly') || row.isIncome) &&
              (!needle || String(row.name).toLowerCase().includes(needle)),
          );
          const from = Number(query.get('offset') ?? 0);
          const limit = Number(query.get('limit') ?? 25);
          return [200, { transactions: matching.slice(from, from + limit), summary: null }];
        },
      ],
      [
        'GET',
        /^\/kyb$/,
        () => [
          200,
          {
            kybStatus: this.verified ? 'approved' : 'not_started',
            missingFields: [],
            application: { status: 'approved', submittedAt: new Date(this.now() - 950 * DemoBackend.HOUR).toISOString() },
          },
        ],
      ],
      [
        'POST',
        /^\/sandbox\/kyb\/status$/,
        ({ body }) => {
          this.verified = body?.status === 'approved';
          user.verifiedAt = this.verified ? iso() : null;
          return [200, { status: this.verified ? 'approved' : 'rejected' }];
        },
      ],
      [
        'POST',
        /^\/sandbox\/(?:crypto\/)?deposits$/,
        ({ body }) => {
          this.shift(String(body?.accountId ?? body?.token ?? 'USDC'), String(body?.amount));
          return [
            200,
            {
              id: 'dep_demo1',
              quoteId: null,
              type: 'deposit',
              status: 'completed',
              amount: String(body?.amount),
              currency: String(body?.token ?? 'USDC'),
              txHash: null,
              transactionId: null,
              accountId: body?.accountId ?? null,
            },
          ];
        },
      ],
      [
        'POST',
        /^\/sandbox\/payins\/(\w+)\/complete$/,
        (_, match) => [
          200,
          {
            id: match[1],
            quoteId: match[1],
            type: 'payin',
            status: 'completed',
            amount: '249.25',
            currency: 'USDC',
            txHash: null,
            transactionId: null,
            accountId: null,
          },
        ],
      ],
      [
        'GET',
        /^\/public\/chains$/,
        () => [
          200,
          {
            tokens: [],
            chains: [
              { chain: 'base', name: 'Base', settlement: true, tokens: [] },
              { chain: 'arb', name: 'Arbitrum', settlement: false, tokens: [] },
              { chain: 'eth', name: 'Ethereum', settlement: false, tokens: [] },
            ],
          },
        ],
      ],
    ];
  }
}
