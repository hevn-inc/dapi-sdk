import { Decimal, DeveloperKey, ENVIRONMENTS, IntentVerifier, type Environment, type Fetch } from '@hevn/dapi-sdk';

import { DIGEST, approval, debit, payload, signed } from '../../_tests/fixtures.ts';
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
  kind: 'payouts' | 'swaps';
  terms: string;
  source: string;
  destination?: string;
  amount: string;
  counterparty: string;
  status: 'awaitingSignature' | 'submitted' | 'settled';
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
    opens: Answer[];
    confirms: (Answer | 'drop' | 'lost')[];
    previews: Answer[];
    authorization?: 'debit' | 'intent' | 'none';
    debitAmount?: string;
    quoteAmount?: string;
    capabilityBank?: string | null;
    banks: Answer[];
  } = { opens: [], confirms: [], previews: [], banks: [] };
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
      key: DeveloperKey.generate(),
      email: DemoBackend.EMAIL,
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
      path: url.pathname.replace('/dapi/v1', '') + url.search,
      body: init?.body ? JSON.parse(String(init.body)) : null,
      idempotencyKey: headers['idempotency-key'],
    };
    this.calls.push(call);
    if (this.options.delayMs) await new Promise((wake) => setTimeout(wake, this.options.delayMs));
    for (const [method, pattern, handler] of this.routes) {
      const match = call.method === method ? url.pathname.replace('/dapi/v1', '').match(pattern) : null;
      if (!match) continue;
      const [status, body] = handler(call, match);
      return new Response(JSON.stringify(body), { status });
    }
    return new Response(JSON.stringify(DemoBackend.refusal('not_found', `No demo route for ${call.method} ${call.path}`)), { status: 404 });
  };

  static refusal(code: string, message: string) {
    return { error: { code, message } };
  }

  sent(path: string): DemoCall[] {
    return this.calls.filter((call) => call.method === 'POST' && call.path === path);
  }

  balanceOf(ref: string): string {
    return String(this.subs.find((account) => account.accountId === ref)?.balance ?? this.main[ref] ?? '0');
  }

  private sub(accountId: string, label: string, asset: string, balance: string, address: string) {
    const stamp = new Date(this.now() - 5 * DemoBackend.HOUR).toISOString();
    return { accountId, kind: 'sub', asset, chain: 'base', address, label, balance, syncedAt: stamp, createdAt: stamp };
  }

  private row(type: string, isIncome: boolean, amount: string, counterparty: string, createdAt: string, status: string, accountId?: string) {
    this.#serial += 1;
    return {
      id: `tx_${String(this.#serial).padStart(4, '0')}`,
      type,
      status,
      isIncome,
      from: { amount, currency: 'USDC' },
      to: { amount, currency: 'USDC' },
      counterparty,
      paymentReference: type === 'payout' ? 'INV-2291' : null,
      txHash: status === 'success' ? `0x${'ab12cd34'.repeat(8)}` : null,
      hasAttachments: false,
      accountId: accountId ?? null,
      createdAt,
    };
  }

  private shift(ref: string, amount: string): void {
    const account = this.subs.find((row) => row.accountId === ref);
    if (account) account.balance = Money.sum([String(account.balance), amount]);
    else this.main[ref] = Money.sum([this.main[ref] ?? '0', amount]);
  }

  private walletOf(ref: string): `0x${string}` {
    return String(this.subs.find((account) => account.accountId === ref)?.address ?? DemoBackend.WALLET) as `0x${string}`;
  }

  private tokenOf(ref: string): string {
    return String(this.subs.find((account) => account.accountId === ref)?.asset ?? ref);
  }

  private rails(accountId?: string) {
    const rail = (product: string, method: string, currency: string, opened: boolean, fields: Record<string, string>, bankName: string) => ({
      product,
      rail: method,
      currency,
      railCurrency: 'USDC',
      method,
      opened,
      status: opened ? (this.verified ? 'active' : 'preparing') : null,
      feeBps: 25,
      supportedAccounts: ['USDC'],
      id: opened ? `bnk_${product}${accountId ?? ''}` : null,
      accountId: accountId ?? null,
      requisites:
        opened && this.verified
          ? { fields, holder: { businessName: 'Acme Treasury Ltd' }, bankName, paymentReference: accountId ? 'ACME-1042' : null, state: 'active' }
          : null,
      blockers: opened && !this.verified ? [{ code: 'kyb_required', field: 'kyb', message: 'The account is not verified yet' }] : [],
    });
    return [
      rail('us', 'ach', 'USD', !accountId || accountId === 'acc_inv1042', { accountNumber: '9800417265', routingNumber: '084106768' }, 'Example Bank N.A.'),
      rail('eu', 'sepa', 'EUR', !accountId, { iban: 'MT29CFTE28004000000000005634364', bic: 'CFTEMTM1' }, 'Example Bank Europe'),
      rail('uk', 'ukfps', 'GBP', false, {}, ''),
    ];
  }

  private swapQuote(source: string, destination: string, amount: string) {
    const move = source.startsWith('acc_') || destination.startsWith('acc_');
    const fee = move ? '0' : Money.portion(amount, 1, 1000);
    return {
      fromAmount: amount,
      fromCurrency: this.tokenOf(source),
      toAmount: Money.sum([amount, `-${fee}`]),
      toCurrency: this.tokenOf(destination),
      rate: '1',
      feeAmount: fee,
      feeCurrency: this.tokenOf(source),
      minimumToAmount: move ? null : Money.sum([amount, `-${fee}`, `-${fee}`]),
      estimated: !move,
    };
  }

  private banks(accountId?: string | null): Answer {
    if (accountId === undefined || accountId === null)
      return [200, { rails: [...this.rails(), ...this.subs.flatMap((account) => this.rails(String(account.accountId)).filter((rail) => rail.opened))] }];
    if (!this.subs.some((account) => account.accountId === accountId)) return [404, DemoBackend.refusal('account_not_found', 'No such account')];
    return [200, { rails: this.rails(accountId).filter((rail) => rail.opened) }];
  }

  private bankProblem(source: string, bankId: unknown): Answer | null {
    if (!bankId) return [422, DemoBackend.refusal('payout_bank_required', 'bankId is required for a payout to a bank contact')];
    const [, { rails }] = this.banks() as [number, { rails: ReturnType<DemoBackend['rails']> }];
    const bank = rails.find((rail) => rail.id === bankId);
    if (!bank || bank.status !== 'active') return [400, DemoBackend.refusal('invalid_request', 'The bank account is unknown or not active')];
    if ((bank.accountId ?? null) !== (source.startsWith('acc_') ? source : null))
      return [409, DemoBackend.refusal('payout_bank_mismatch', 'The bank account was opened on another account')];
    return null;
  }

  private open(kind: 'payouts' | 'swaps', call: DemoCall): Answer {
    const scripted = this.script.opens.shift();
    if (scripted) return scripted;
    const body = call.body ?? {};
    const source = String(body.sourceAccount ?? 'USDC');
    const destination = body.destinationAccount === undefined ? undefined : String(body.destinationAccount);
    const amount = String(body.amount);
    const token = this.tokenOf(source);
    if (token !== 'USDC' && token !== 'EURC') return [409, DemoBackend.refusal('source_account_unsupported', `${token} cannot be spent in this demo`)];
    const contact = this.contacts.find((row) => row.id === body.contactId) as
      | { name: string; bank?: { currency: string }; crypto?: { address: `0x${string}` } }
      | undefined;
    const refused = kind === 'payouts' && contact?.bank ? this.bankProblem(source, body.bankId) : null;
    if (refused) return refused;
    const swap = kind === 'swaps' && !source.startsWith('acc_') && !destination?.startsWith('acc_');
    this.#serial += 1;
    const key = call.idempotencyKey ?? `auto-${this.#serial}`;
    const terms = JSON.stringify([kind, source, destination, amount, body.contactId, body.bankId]);
    const payment = this.payments.get(key) ?? {
      id: `${kind === 'payouts' ? 'po' : 'sw'}_demo${this.#serial}`,
      kind,
      terms,
      source,
      destination,
      amount,
      counterparty: contact?.name ?? destination ?? '',
      status: 'awaitingSignature',
      reads: 0,
      transactionHash: `0x${String(this.#serial).padStart(4, '0')}${'9e3b7a1c'.repeat(7)}5d2f`,
    };
    if (payment.terms !== terms) return [409, DemoBackend.refusal('idempotency_key_reused', 'This key already names another payment')];
    this.payments.set(key, payment);
    const quote =
      kind === 'swaps'
        ? this.swapQuote(source, destination ?? '', amount)
        : {
            fromAmount: this.script.quoteAmount ?? amount,
            fromCurrency: token,
            sourceAccount: source.startsWith('acc_') ? null : source,
            toAmount: contact?.bank ? Money.sum([amount, '-1.50']) : amount,
            toCurrency: contact?.bank?.currency ?? token,
            feeAmount: contact?.bank ? '1.50' : '0',
          };
    const authorization = this.script.authorization ?? (swap ? 'intent' : 'debit');
    const shared = {
      id: payment.id,
      kind: contact?.bank ? 'fiat' : 'onchain',
      idempotencyKey: key,
      quote,
      contact: null,
      sourceAccount: source,
      destinationAccount: destination,
    };
    if (authorization === 'none' && payment.status === 'awaitingSignature') this.fund(payment, 'settled');
    if (payment.status !== 'awaitingSignature') return [200, { ...shared, status: payment.status, approval: null, debit: null, intent: null }];
    const to = kind === 'swaps' ? (swap ? DemoBackend.FUNDING : this.walletOf(destination ?? '')) : (contact?.crypto?.address ?? DemoBackend.FUNDING);
    const expiry = this.now() + 100_000;
    const described = {
      ...debit({ from: this.walletOf(source), to, token, amountAtomic: Decimal.toUnits(this.script.debitAmount ?? amount, 6) }),
      amount: this.script.debitAmount ?? amount,
    };
    const signable =
      authorization === 'debit'
        ? { ...signed(described, { expiry }), intent: null }
        : {
            approval: approval({ hash: IntentVerifier.replaySafeHash(DemoBackend.WALLET, this.environment.chainId, DIGEST), expiry }),
            debit: null,
            intent: { digest: DIGEST, settles: 'message_signature' },
          };
    return [201, { ...shared, status: 'awaitingSignature', authorization, ...signable }];
  }

  private fund(payment: DemoPayment, status: 'submitted' | 'settled'): void {
    payment.status = status;
    this.shift(payment.source, `-${payment.amount}`);
    if (payment.destination) this.shift(payment.destination, payment.amount);
    const account = payment.source.startsWith('acc_') ? payment.source : undefined;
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

  private confirm(kind: string, id: string, call: DemoCall): Answer {
    const scripted = this.script.confirms.shift();
    if (scripted === 'drop') throw new TypeError('fetch failed');
    if (scripted && scripted !== 'lost') return scripted;
    const payment = [...this.payments.values()].find((row) => row.id === id);
    if (!payment || !call.body?.signature) return [404, DemoBackend.refusal('not_found', 'No such payment')];
    if (payment.status !== 'awaitingSignature') return [409, DemoBackend.refusal(`${kind.slice(0, -1)}_not_confirmable`, 'This payment was already confirmed')];
    this.fund(payment, 'submitted');
    if (scripted === 'lost') throw new TypeError('fetch failed');
    return [200, { id, status: 'submitted', transactionHash: payment.transactionHash, pollUrl: `${this.environment.apiUrl}/${kind}/${id}` }];
  }

  private read(id: string): Answer {
    const payment = [...this.payments.values()].find((row) => row.id === id);
    if (!payment) return [404, DemoBackend.refusal('not_found', 'No such payment')];
    payment.reads += 1;
    if (payment.status === 'submitted' && payment.reads >= (this.options.readsToSettle ?? 1)) payment.status = 'settled';
    return [200, { id, status: payment.status, transactionHash: payment.transactionHash, createdAt: new Date(this.now()).toISOString() }];
  }

  private table(): [string, RegExp, Handler][] {
    const iso = () => new Date(this.now()).toISOString();
    const profile = {
      id: 'cl_acme7YQ2Kf',
      status: 'ready',
      name: 'Acme Treasury Ltd',
      email: DemoBackend.EMAIL,
      kybStatus: this.verified ? 'approved' : 'notStarted',
      verifiedAt: new Date(this.now() - 900 * DemoBackend.HOUR).toISOString(),
      baseSmartWallet: DemoBackend.WALLET,
      transferPolicy: { allowFiat: true, allowCrypto: true, allowThirdParty: true, allowSwap: true, dualApproval: false, isFrozen: false },
    };
    return [
      [
        'POST',
        /^\/auth\/challenge$/,
        ({ body }) => {
          const expiry = Number(body?.requestExpiry);
          const message = `I am the owner of ${body?.email} ${body?.nonce}`;
          return [
            200,
            {
              challengeId: 'c1',
              payload: payload({ message, expiry, idempotencyKey: `developer-key-login:00ff:${body?.nonce}` }),
              expiresAt: new Date(expiry).toISOString(),
            },
          ];
        },
      ],
      ['POST', /^\/auth\/token$/, () => [200, { accessToken: 'demo-access', refreshToken: 'demo-refresh', expiresIn: 3600, userId: profile.id }]],
      ['GET', /^\/client$/, () => [200, profile]],
      [
        'GET',
        /^\/client\/balance$/,
        () => [
          200,
          {
            clientId: profile.id,
            baseSmartWallet: DemoBackend.WALLET,
            totalUsd: Money.sum([...Object.values(this.main), ...this.subs.map((account) => String(account.balance))]),
            accounts: [
              ...Object.entries(this.main).map(([account, balance]) => ({ account, balance, usdValue: balance })),
              ...this.subs.map((account) => ({ account: account.asset, balance: account.balance, usdValue: account.balance, accountId: account.accountId })),
            ],
          },
        ],
      ],
      ['GET', /^\/client\/accounts$/, () => [200, { items: this.subs, nextCursor: null }]],
      ['GET', /^\/client\/accounts\/(\w+)$/, (_, match) => [200, this.subs.find((account) => account.accountId === match[1])]],
      [
        'POST',
        /^\/client\/accounts$/,
        ({ body }) => {
          const scripted = this.script.opens.shift();
          if (scripted) return scripted;
          const existing = this.subs.find((account) => account.label === body?.label && account.asset === body?.asset);
          if (existing) return [200, existing];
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
      ['GET', /^\/banks$/, ({ path }) => this.script.banks.shift() ?? this.banks(new URLSearchParams(path.split('?')[1]).get('accountId'))],
      [
        'GET',
        /^\/banks\/(\w+)$/,
        ({ path }, match) => [200, this.rails(new URLSearchParams(path.split('?')[1]).get('accountId') ?? undefined).find((rail) => rail.product === match[1])],
      ],
      [
        'POST',
        /^\/banks$/,
        ({ body }) => [
          201,
          { ...this.rails(body?.accountId as string | undefined).find((rail) => rail.product === body?.product), opened: true, status: 'preparing' },
        ],
      ],
      [
        'POST',
        /^\/swaps\/preview$/,
        ({ body }) => [
          200,
          {
            sourceAccount: body?.sourceAccount,
            destinationAccount: body?.destinationAccount,
            quote: this.swapQuote(String(body?.sourceAccount), String(body?.destinationAccount), String(body?.amount)),
          },
        ],
      ],
      [
        'POST',
        /^\/payouts\/preview$/,
        ({ body }) =>
          this.script.previews.shift() ?? [
            200,
            {
              toAmount: Money.sum([String(body?.amount), '-1.50']),
              toCurrency: body?.rail === 'sepa' ? 'EUR' : 'USD',
              minAmount: '5.00',
              feeAmount: '0.50',
              fixedFee: '1.00',
            },
          ],
      ],
      ['POST', /^\/(payouts|swaps)$/, (call, match) => this.open(match[1] as 'payouts' | 'swaps', call)],
      ['POST', /^\/(payouts|swaps)\/(\w+)\/confirm$/, (call, match) => this.confirm(match[1], match[2], call)],
      ['GET', /^\/(?:payouts|swaps)\/(\w+)$/, (_, match) => this.read(match[1])],
      ['GET', /^\/contacts$/, () => [200, { items: this.contacts, nextCursor: null }]],
      [
        'POST',
        /^\/contacts$/,
        ({ body }) => {
          const contact = { id: `ct_demo${this.contacts.length + 1}`, isExternal: true, createdAt: iso(), ...body };
          this.contacts.push(contact);
          return [201, contact];
        },
      ],
      [
        'GET',
        /^\/contacts\/(\w+)\/capabilities$/,
        (_, match) => {
          const bank = this.contacts.find((row) => row.id === match[1])?.bank as { method: string; currency: string } | undefined;
          const option = bank
            ? {
                bankId: this.script.capabilityBank === undefined ? (bank.currency === 'EUR' ? 'bnk_eu' : 'bnk_us') : this.script.capabilityBank,
                method: bank.method,
                currency: bank.currency,
                available: true,
                minAmount: '5.00',
                maxAmount: '250000.00',
                feeBps: 25,
                fixedFee: '1.00',
              }
            : { method: 'onchain', currency: 'USDC', available: true, minAmount: '0.01' };
          return [200, { contactId: match[1], available: true, options: [option] }];
        },
      ],
      [
        'POST',
        /^\/payins$/,
        ({ body }) => {
          const amount = String(body?.amount);
          return [
            201,
            {
              id: 'pi_demo1',
              status: 'awaitingFunds',
              rail: body?.rail ?? null,
              quote: { amount, currency: body?.currency, settlementAmount: Money.sum([amount, '-0.75']), feeAmount: '0.75', feeCurrency: body?.currency },
              createdAt: iso(),
            },
          ];
        },
      ],
      [
        'POST',
        /^\/payins\/(\w+)\/instructions$/,
        (_, match) => [
          200,
          {
            payinId: match[1],
            kind: 'bank',
            amount: '250.00',
            currency: 'EUR',
            paymentReference: 'HVN-88213',
            singleUse: true,
            requisites: { fields: { iban: 'MT29CFTE28004000000000005634364', bic: 'CFTEMTM1' }, holder: {}, bankName: 'Example Bank Europe', state: 'active' },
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
              (!needle || String(row.counterparty).toLowerCase().includes(needle)),
          );
          const from = Number(query.get('cursor') ?? 0);
          const limit = Number(query.get('limit') ?? 25);
          return [200, { items: matching.slice(from, from + limit), nextCursor: matching.length > from + limit ? String(from + limit) : null }];
        },
      ],
      [
        'GET',
        /^\/client\/kyb$/,
        () => [
          200,
          { status: 'approved', missing: [], application: { status: 'approved', submittedAt: new Date(this.now() - 950 * DemoBackend.HOUR).toISOString() } },
        ],
      ],
      [
        'POST',
        /^\/sandbox\/kyb\/status$/,
        ({ body }) => {
          this.verified = body?.status === 'approved';
          profile.kybStatus = this.verified ? 'approved' : 'rejected';
          return [200, { status: profile.kybStatus }];
        },
      ],
      [
        'POST',
        /^\/sandbox\/deposits$/,
        ({ body, idempotencyKey }) => {
          this.shift(String(body?.accountId ?? body?.token ?? 'USDC'), String(body?.amount));
          return [
            200,
            {
              depositId: 'dep_demo1',
              status: 'settled',
              token: body?.token ?? 'USDC',
              amount: body?.amount,
              credited: body?.amount,
              currency: 'USDC',
              idempotencyKey,
            },
          ];
        },
      ],
      [
        'POST',
        /^\/sandbox\/payins\/(\w+)\/complete$/,
        (_, match) => [
          200,
          { depositId: match[1], status: 'settled', token: 'USDC', amount: '250.00', credited: '249.25', currency: 'EUR', idempotencyKey: '' },
        ],
      ],
      [
        'GET',
        /^\/chains$/,
        () => [
          200,
          {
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
