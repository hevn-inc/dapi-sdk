import { randomUUID } from 'node:crypto';
import { useEffect, useRef, useState } from 'react';
import { Box, Text, useAnimation } from 'ink';
import { Decimal, HevnApiError, type Contact, type PayoutQuote } from '@hevn/dapi-sdk';

import { Form, Load, Select, TextInput, Then, useAction, type Choice } from '../controls.tsx';
import {
  Amount,
  Desk,
  Failure,
  type AccountRow,
  type BankRoute,
  type Order,
  type Rail,
  type RouteOption,
  type Sent,
  type Transfer,
  type TransferRequest,
} from '../desk.ts';
import { Money } from '../money.ts';
import { useKeymap, useLock, useShell, type ScreenProps } from '../shell.ts';
import { Card, Field, Meter, Modal, Pill, Steps, Timeline, useLook, useViewport, type Stage } from '../ui.tsx';
import { Describe, StatusPill } from './shared.tsx';

type Target = { kind: 'account'; account: AccountRow } | { kind: 'contact'; contact: Contact };
type PayoutRequest = Extract<TransferRequest, { kind: 'payout' }>;
type PayoutTransfer = Extract<Transfer, { kind: 'payout' }>;
type Outcome = 'sending' | 'done' | 'unsigned' | 'unknown';

interface Routed {
  option: RouteOption;
  bank?: BankRoute;
}

type Step =
  | { at: 'source' }
  | { at: 'target'; source: AccountRow }
  | { at: 'amount'; source: AccountRow; target: Target }
  | { at: 'method'; request: PayoutRequest }
  | { at: 'pricing'; request: TransferRequest }
  | { at: 'checkout'; order: Order; resumed: boolean };

export class Orders {
  static readonly STEPS = ['Source', 'Recipient', 'Amount', 'Review', 'Sign', 'Receipt'];
  static readonly PENDING = new Set(['submitted', 'awaitingSignature']);
  static readonly AUTHORIZATIONS: Record<string, string> = {
    debit: 'An exact debit, checked against what you approved',
    intent: 'An order bound to your main account, amount as quoted',
    earlier: 'Signed in an earlier attempt of this same payment',
    proposed: 'Not signed: filed as a transfer request for a person to approve in the HEVN app',
    none: 'Sent without a signature',
  };

  static targets(accounts: AccountRow[], contacts: Contact[], source: AccountRow): Choice<Target>[] {
    const own = Describe.accounts(Desk.destinations(accounts, source), 'Your accounts').map((choice) => ({
      ...choice,
      value: { kind: 'account', account: choice.value } as Target,
    }));
    const saved = contacts.map((contact) => ({
      value: { kind: 'contact', contact } as Target,
      label: contact.name,
      hint: Describe.contact(contact),
      group: 'Recipients',
    }));
    return [...own, ...saved];
  }

  static method(option: RouteOption): string {
    const fee = [option.feeBps ? `${Number(option.feeBps) / 100}%` : null, option.fixedFee ? `${Money.show(option.fixedFee)} fixed` : null]
      .filter(Boolean)
      .join(' + ');
    return `fee ${fee || 'none'} · min ${Money.show(option.minAmount)}${option.maxAmount ? ` · max ${Money.show(option.maxAmount)}` : ''}`;
  }

  static problem(option: RouteOption, request: PayoutRequest): string | null {
    if (!option.available) return option.blockers?.[0]?.message ?? 'This payment method is not available right now';
    if (Decimal.compare(request.amount, option.minAmount) < 0) return `The minimum for this method is ${Money.show(option.minAmount)}`;
    if (option.maxAmount && Decimal.compare(request.amount, option.maxAmount) > 0) return `The maximum for this method is ${Money.show(option.maxAmount)}`;
    if (option.documentsRequired) return 'This method needs a supporting document, which this app cannot attach';
    if (option.memoRequired && !request.paymentReference) return 'This method needs a payment reference. Go back and add one';
    if (option.purposeRequired && !request.purpose) return 'This method needs a purpose. Go back and add one';
    return null;
  }

  static routes(request: PayoutRequest, options: RouteOption[], banks: Rail[]): Routed[] {
    const usable = options.filter((option) => !Orders.problem(option, request));
    if (!request.contact.bank) return usable.slice(0, 1).map((option) => ({ option }));
    if (request.source.kind !== 'main') {
      return usable.slice(0, 1).flatMap((option) => banks.map((rail) => ({ option, bank: { bankId: rail.id ?? '', label: Desk.bankLabel(rail) } })));
    }
    return usable.flatMap((option) => {
      const rail = banks.find((mine) => mine.id === option.bankId);
      const owned = !option.sourceAccounts || option.sourceAccounts.some((account) => account === request.source.token);
      return option.bankId && owned
        ? [{ option, bank: { bankId: option.bankId, label: rail ? Desk.bankLabel(rail) : `${option.method} · ${option.currency} · ${option.bankId}` } }]
        : [];
    });
  }

  static unchanged({ quote, source, amount }: PayoutTransfer): boolean {
    return quote.toCurrency === source.token && Decimal.equal(quote.minToAmount ?? quote.toAmount, amount);
  }

  static converts({ quote, source }: PayoutTransfer): boolean {
    return ![quote.fromCurrency, source.token, source.token === 'EURC' ? 'EUR' : 'USD'].includes(quote.toCurrency);
  }

  static fee(transfer: PayoutTransfer): string {
    const { feeAmount, feeCurrency, fees, giftCredit, minToAmount, toAmount, paymentChannel } = transfer.quote;
    if (feeAmount == null) return 'not stated by HEVN';
    const charged = `${Money.show(feeAmount)} ${feeCurrency ?? ''}`;
    const conversion = fees?.find((line) => line.kind === 'fx');
    const listed = (fees ?? []).reduce((total, line) => total + Number(line.amount), 0);
    const inRate = Number((listed - Number(giftCredit ?? 0) - Number(feeAmount)).toFixed(6));
    if (conversion && inRate > 0)
      return `${charged} + ${conversion.estimated ? 'about ' : ''}${Money.show(inRate)} ${feeCurrency ?? ''} for the conversion, inside the rate`;
    if (!conversion && paymentChannel === 'iban' && Orders.converts(transfer)) return `${charged}, any conversion fee is inside the rate`;
    if (Number(feeAmount) !== 0) return charged;
    return Decimal.equal(minToAmount ?? toAmount, transfer.amount) ? 'none' : 'included in the amount received';
  }

  static received(transfer: PayoutTransfer): string {
    const { quote, amount } = transfer;
    if (Orders.unchanged(transfer)) return `${Money.show(amount)} ${quote.toCurrency}`;
    if (quote.paymentChannel === 'iban' && quote.estimated !== false)
      return `about ${Money.show(quote.toAmount)} ${quote.toCurrency}, the bank may set the final amount`;
    return `at least ${Money.show(quote.minToAmount ?? quote.toAmount)} ${quote.toCurrency}`;
  }

  static expired(transfer: Transfer, error: unknown): boolean {
    return transfer.kind === 'payout' && error instanceof HevnApiError && (error.code === 'quote_expired' || error.status === 410);
  }

  static rows(transfer: Transfer): [string, string][] {
    const { source, amount } = transfer;
    const rows: [string, string][] = [
      ['From', Describe.account(source)],
      ['From address', source.address ?? 'read when signing'],
    ];
    if (transfer.kind === 'move') {
      const { destination, quote } = transfer;
      rows.push(
        ['To', Describe.account(destination)],
        ['To address', destination.address ?? 'read when signing'],
        ['Amount', `${Money.show(amount)} ${source.token}`],
      );
      if (Desk.sameToken(source, destination)) return [...rows, ['Fee', 'none'], ['Arrives', `${Money.show(amount)} ${destination.token}`]];
      return [
        ...rows,
        ['Rate', String(quote.rate ?? '')],
        ['Fee', `at most ${Money.show(quote.feeAmount)} ${quote.feeCurrency ?? ''}`],
        ['Arrives', `${quote.estimated ? '≈ ' : ''}${Money.show(quote.toAmount)} ${quote.toCurrency}`],
        ['At least', `${Money.show(quote.minToAmount ?? quote.toAmount)} ${quote.toCurrency}`],
      ];
    }
    const { contact } = transfer;
    rows.push(['To', contact.name], ...Describe.destination(contact).slice(1), ['Amount', `${Money.show(amount)} ${source.token}`]);
    if (transfer.bank) rows.push(['Paid through', transfer.bank.label]);
    rows.push(['Fee', Orders.fee(transfer)], ['Recipient gets', Orders.received(transfer)]);
    if (transfer.paymentReference) rows.push(['Reference', transfer.paymentReference]);
    if (transfer.purpose) rows.push(['Purpose', transfer.purpose]);
    return rows;
  }

  static title(transfer: Transfer): string {
    if (transfer.kind === 'payout') return `Pay ${transfer.contact.name}`;
    return Desk.sameToken(transfer.source, transfer.destination)
      ? 'Move between your accounts'
      : `Swap ${transfer.source.token} to ${transfer.destination.token}`;
  }

  static guarantee(transfer: Transfer): string {
    const sum = `${Money.show(transfer.amount)} ${transfer.source.token}`;
    if (!Desk.exactDebit(transfer))
      return `This may be signed as an order bound to your main account. The amount is then ${sum} as quoted by HEVN; it is not re-derived from what is signed.`;
    return `The signature is refused unless it debits exactly ${sum} from this account${Desk.paysTo(transfer) ? ' to the destination above' : ''}.`;
  }

  static confirmation(transfer: Transfer, production: boolean): 'enter' | 'y' | 'amount' {
    return !production ? 'enter' : Desk.exactDebit(transfer) ? 'y' : 'amount';
  }

  static height(texts: string[], rows: [string, string][], width: number): number {
    const wrapped = (text: string, room: number) => Math.max(1, Math.ceil(text.length / Math.max(1, room)));
    return texts.reduce((lines, text) => lines + wrapped(text, width), 0) + rows.reduce((lines, [, value]) => lines + wrapped(value, width - 16), 0) + 6;
  }

  static stages(outcome: Outcome, sent: Sent | null, elapsed: string): Stage[] {
    if (outcome === 'sending') {
      return [
        { label: 'Verify and sign', state: 'active', note: `checking what is signed${elapsed}` },
        { label: 'Submit', state: 'pending' },
        { label: 'Settle', state: 'pending' },
      ];
    }
    if (outcome === 'unsigned') {
      return [
        { label: 'Verify and sign', state: 'failed', note: 'nothing was signed' },
        { label: 'Submit', state: 'pending' },
        { label: 'Settle', state: 'pending' },
      ];
    }
    if (outcome === 'unknown' || !sent) {
      return [
        { label: 'Verify and sign', state: 'done', note: 'a signature was posted' },
        { label: 'Submit', state: 'unknown', note: 'no answer, the outcome is unknown' },
        { label: 'Settle', state: 'pending' },
      ];
    }
    const failed = sent.status === 'failed' || sent.status === 'refunded';
    const settling = Orders.PENDING.has(sent.status);
    return [
      { label: 'Verify and sign', state: 'done', note: sent.authorization === 'none' ? 'no signature was asked for' : 'signed what you approved' },
      { label: 'Submit', state: failed ? 'failed' : 'done', note: failed ? undefined : 'accepted' },
      {
        label: 'Settle',
        state: settling ? 'active' : failed ? 'failed' : 'done',
        note: settling ? 'still settling, checked every few seconds' : failed ? sent.status : 'done',
      },
    ];
  }
}

export function SendScreen({ intent }: ScreenProps) {
  const { desk } = useShell();
  const [round, setRound] = useState(0);
  return (
    <Load load={async () => ({ holdings: await desk.holdings(), contacts: await desk.contacts() })} lines={6} watch={String(round)}>
      {({ holdings, contacts }) => (
        <Wizard key={round} accounts={holdings.accounts} contacts={contacts.items} preset={round ? undefined : intent} onDone={() => setRound(round + 1)} />
      )}
    </Load>
  );
}

function Wizard({ accounts, contacts, preset, onDone }: { accounts: AccountRow[]; contacts: Contact[]; preset?: string; onDone: () => void }) {
  const { desk } = useShell();
  const sources = Desk.sources(accounts);
  const [step, setStep] = useState<Step>(() => {
    const source = sources.find((row) => row.ref === preset);
    return desk.pending ? { at: 'checkout', order: desk.pending, resumed: true } : source ? { at: 'target', source } : { at: 'source' };
  });
  const [stage, setStage] = useState(step.at === 'checkout' ? 5 : 3);
  const position = step.at === 'source' ? 0 : step.at === 'target' ? 1 : step.at === 'amount' ? 2 : stage;
  useLock('flow', step.at !== 'source');

  return (
    <Box flexDirection="column">
      {position === 4 ? null : (
        <Box marginBottom={1}>
          <Steps steps={Orders.STEPS} current={position} />
        </Box>
      )}
      {step.at === 'source' ? (
        <Card title="Pay from">
          <Select choices={Describe.accounts(sources)} onSelect={(source) => setStep({ at: 'target', source })} empty="No account can send funds yet" />
        </Card>
      ) : step.at === 'target' ? (
        <Card title={`Send from ${Describe.account(step.source)} to`}>
          <Select
            choices={Orders.targets(accounts, contacts, step.source)}
            onSelect={(target) => setStep({ at: 'amount', source: step.source, target })}
            onCancel={() => setStep({ at: 'source' })}
            empty="No recipients yet. Add one in Recipients"
          />
        </Card>
      ) : step.at === 'amount' ? (
        <Card title="Amount" aside={<Text dimColor>{`available ${Money.show(step.source.balance)} ${step.source.token}`}</Text>}>
          <Form
            fields={[
              {
                name: 'amount',
                label: `Amount in ${step.source.token}`,
                money: true,
                placeholder: '0.00',
                check: (value) => Amount.problem(value, step.source.balance),
              },
              ...(step.target.kind === 'contact'
                ? [
                    {
                      name: 'reference',
                      label: 'Reference',
                      optional: true,
                      check: (value: string) => (value.length > 140 ? 'Keep it under 140 characters' : null),
                    },
                    { name: 'purpose', label: 'Purpose', optional: true, check: (value: string) => (value.length > 64 ? 'Keep it under 64 characters' : null) },
                  ]
                : []),
            ]}
            onSubmit={({ amount, reference, purpose }) => {
              const { source, target } = step;
              setStage(3);
              if (target.kind === 'account') return setStep({ at: 'pricing', request: { kind: 'move', source, destination: target.account, amount } });
              const request: PayoutRequest = { kind: 'payout', source, contact: target.contact, amount, paymentReference: reference, purpose };
              setStep(Desk.paysTo(request) ? { at: 'pricing', request } : { at: 'method', request });
            }}
            onCancel={() => setStep({ at: 'target', source: step.source })}
          />
        </Card>
      ) : step.at === 'method' ? (
        <Load
          key="method"
          load={async () => ({
            options: (await desk.routes(step.request.contact, step.request.amount)).options,
            banks: step.request.contact.bank ? (await desk.banks(step.request.source)).filter((rail) => rail.status === 'active' && rail.id) : [],
          })}
          placeholder={<Text dimColor>Reading how this recipient can be paid</Text>}
          onCancel={() => setStep({ at: 'target', source: step.request.source })}
        >
          {({ options, banks }) => (
            <Routing
              request={step.request}
              options={options}
              routes={Orders.routes(step.request, options, banks)}
              onReady={(routed) => setStep({ at: 'pricing', request: { ...step.request, ...routed } })}
              onBack={() => setStep({ at: 'target', source: step.request.source })}
            />
          )}
        </Load>
      ) : step.at === 'pricing' ? (
        <Load
          key="pricing"
          load={() => desk.price(step.request)}
          placeholder={<Text dimColor>Getting a quote. Nothing is reserved yet.</Text>}
          onCancel={() => setStep({ at: 'target', source: step.request.source })}
        >
          {(transfer) => (
            <Then value={transfer} run={(priced) => setStep({ at: 'checkout', order: { transfer: priced, idempotencyKey: randomUUID() }, resumed: false })} />
          )}
        </Load>
      ) : (
        <Checkout
          order={step.order}
          resumed={step.resumed}
          onStage={setStage}
          onBack={() => setStep({ at: 'target', source: step.order.transfer.source })}
          onReprice={() => setStep({ at: 'pricing', request: step.order.transfer })}
          onDone={onDone}
        />
      )}
    </Box>
  );
}

function Routing({
  request,
  options,
  routes,
  onReady,
  onBack,
}: {
  request: PayoutRequest;
  options: RouteOption[];
  routes: Routed[];
  onReady: (routed: Routed) => void;
  onBack: () => void;
}) {
  const { go } = useShell();
  const { source, contact } = request;
  const payable = options.some((option) => !Orders.problem(option, request));
  const stranded = payable && routes.length === 0;
  useKeymap(
    [
      { key: 'd', label: 'request bank details for this account', run: () => go('deposit', source.ref) },
      { key: 'escape', label: 'back', run: onBack },
    ],
    stranded,
  );

  if (routes.length === 1) return <Then value={routes[0]} run={onReady} />;
  if (stranded) {
    return (
      <Card title={`${source.kind === 'main' ? `The main ${source.token} account` : 'This sub account'} has no bank account for this payment`} tone="warn">
        <Text>{`A payout to a bank recipient goes through an active bank account of the account that pays, and ${Describe.account(source)} has none that can pay ${contact.name}.`}</Text>
        <Text dimColor>Press d to request bank details for it in Deposit, or go back and pay from another account.</Text>
      </Card>
    );
  }
  if (!payable) {
    return (
      <Card title={`${contact.name} cannot be paid like this`}>
        <Select
          choices={options.map((option) => ({
            value: option,
            label: `${option.method} · ${option.currency}`,
            hint: Orders.method(option),
            blocked: Orders.problem(option, request) ?? 'Not available',
          }))}
          onSelect={() => undefined}
          onCancel={onBack}
          empty="This recipient cannot be paid right now"
        />
      </Card>
    );
  }
  return (
    <Card title={`Pay ${contact.name} through`}>
      <Select
        choices={routes.map((routed) => ({ value: routed, label: routed.bank?.label ?? routed.option.method, hint: Orders.method(routed.option) }))}
        onSelect={onReady}
        onCancel={onBack}
      />
    </Card>
  );
}

function Checkout({
  order,
  resumed,
  onStage,
  onBack,
  onReprice,
  onDone,
}: {
  order: Order;
  resumed: boolean;
  onStage: (stage: number) => void;
  onBack: () => void;
  onReprice: () => void;
  onDone: () => void;
}) {
  const { desk, toast, go, armMs } = useShell();
  const look = useLook();
  const viewport = useViewport();
  const { transfer, idempotencyKey } = order;
  const action = useAction(() => desk.send(order));
  const [view, setView] = useState<'review' | 'sign' | 'sent'>(resumed ? 'sent' : 'review');
  const [typed, setTyped] = useState('');
  const openedAt = useRef(0);
  const rows = Orders.rows(transfer);
  const confirmation = Orders.confirmation(transfer, desk.production);
  const result = action.phase === 'done' ? action.value : null;
  const posted = desk.signed.has(idempotencyKey);
  const outcome: Outcome = action.phase === 'running' ? 'sending' : result ? result.outcome : posted || resumed ? 'unknown' : 'unsigned';
  const error = result && result.outcome !== 'done' ? result.error : action.phase === 'failed' ? action.error : null;
  const stale = outcome === 'unsigned' && Orders.expired(transfer, error);
  const tone = desk.production ? 'bad' : 'warn';
  const question = `${desk.production ? `${look.glyph.warn} PRODUCTION, real money · sign with your signing key` : 'Sign with your signing key?'} · ${Orders.title(transfer)}`;
  const guarantee = Orders.guarantee(transfer);
  const needed = Orders.height([question, guarantee], rows, Math.min(92, viewport.columns - 6) - 6);
  const fits = needed <= viewport.rows - (viewport.compact ? 12 : 11);

  const show = (next: 'review' | 'sign' | 'sent') => {
    openedAt.current = Date.now();
    setTyped('');
    setView(next);
    onStage(next === 'review' ? 3 : next === 'sign' ? 4 : 5);
  };
  const sign = () => {
    if (Date.now() - openedAt.current < armMs) return;
    show('sent');
    action.start();
  };
  useLock('modal', view === 'sign' || action.phase === 'running');
  useEffect(() => {
    if (view !== 'sent' || action.phase === 'idle') return;
    if (outcome === 'unsigned') toast('bad', 'Nothing was signed');
    if (outcome === 'unknown') toast('warn', 'Outcome unknown. Retry with the same key or check Activity');
  }, [view, outcome, action.phase]);

  useKeymap(
    [
      { key: 'enter', label: 'continue to sign', run: () => show('sign') },
      { key: 'escape', label: 'back', run: onBack },
    ],
    view === 'review',
  );
  useKeymap(
    [
      { key: 'enter', label: 'sign and send', when: fits && confirmation === 'enter', run: sign },
      { key: 'y', label: 'sign and send', when: fits && confirmation === 'y', run: sign },
      {
        key: 'escape',
        label: 'cancel',
        run: () => {
          show('review');
          toast('accent', 'Cancelled. Nothing was signed.');
        },
      },
    ],
    view === 'sign',
  );
  useKeymap(
    [
      { key: 'r', label: 'retry with the same key', when: (outcome === 'unsigned' && !stale) || outcome === 'unknown', run: action.start },
      { key: 'escape', label: 'back to review', when: outcome === 'unsigned' && !stale, run: () => show('review') },
      {
        key: 'p',
        label: 'price it again',
        when: stale,
        run: () => {
          onStage(3);
          onReprice();
        },
      },
      { key: 'escape', label: 'back', when: stale, run: onBack },
      { key: 'a', label: 'check Activity', when: outcome === 'unknown', run: () => go('activity') },
      { key: 'enter', label: 'new payment', when: outcome === 'done', run: onDone },
    ],
    view === 'sent' && outcome !== 'sending',
  );

  if (view === 'sent') return <Receipt order={order} outcome={outcome} sent={result?.outcome === 'done' ? result.sent : null} error={error} />;
  if (view === 'sign' && !fits) {
    return (
      <Card title="The terminal is too short to sign" tone={tone}>
        <Text>{`The signing prompt needs ${needed + (viewport.compact ? 12 : 11)} rows to show every detail and this terminal has ${viewport.rows}. Make the window taller, or press Esc.`}</Text>
      </Card>
    );
  }
  if (view === 'sign') {
    return (
      <Modal title={question} tone={tone} width={92} dense>
        <Box flexDirection="column" marginTop={1}>
          {rows.map(([label, value], index) => (
            <Field key={`${index}:${label}`} label={label} width={16}>
              {value}
            </Field>
          ))}
        </Box>
        <Box marginTop={1}>
          <Text color={look.loud(tone)}>{guarantee}</Text>
        </Box>
        <Box marginTop={1} gap={1}>
          <Text bold>
            {confirmation === 'amount'
              ? `Type the amount ${transfer.amount} and press Enter to sign:`
              : confirmation === 'y'
                ? 'Press y to sign and send.'
                : 'Press Enter to sign and send.'}
          </Text>
          {confirmation === 'amount' ? (
            <TextInput
              value={typed}
              money
              onChange={setTyped}
              onSubmit={(text) => (Amount.problem(text) === null && Decimal.equal(text, transfer.amount) ? sign() : setTyped(''))}
            />
          ) : null}
        </Box>
        <Text dimColor>Esc cancels and nothing is signed.</Text>
      </Modal>
    );
  }
  return (
    <Card title={`Review · ${Orders.title(transfer)}`} tone="accent">
      {rows.map(([label, value], index) => (
        <Field key={`${index}:${label}`} label={label} width={16}>
          {value}
        </Field>
      ))}
      <Box marginTop={1}>
        <Text dimColor>
          {`Nothing has been booked or signed yet.${transfer.kind === 'payout' && transfer.quote.expiresAt ? ` The price is valid until ${transfer.quote.expiresAt.slice(11, 19)} UTC.` : ''} Press Enter to open the signing prompt.`}
        </Text>
      </Box>
    </Card>
  );
}

function Receipt({ order, outcome, sent, error }: { order: Order; outcome: Outcome; sent: Sent | null; error: unknown }) {
  const { desk, toast, pollMs } = useShell();
  const look = useLook();
  const { transfer, idempotencyKey } = order;
  const [tracked, setTracked] = useState<Sent | null>(null);
  const { frame, time } = useAnimation({ interval: 150, isActive: look.motion && outcome === 'sending' });
  const current = outcome === 'done' ? (tracked?.id === sent?.id && tracked ? tracked : sent) : null;
  const settling = current ? Orders.PENDING.has(current.status) : false;
  const summary = `${Money.show(transfer.amount)} ${transfer.source.token} ${look.glyph.right} ${transfer.kind === 'payout' ? transfer.contact.name : Describe.account(transfer.destination)}`;

  useEffect(() => {
    if (sent)
      toast(Describe.tone(sent.status), `${sent.status === 'settled' ? 'Sent' : Describe.tone(sent.status) === 'bad' ? 'Failed' : 'Submitted'} ${summary}`);
  }, [sent]);
  useEffect(() => {
    if (!current || !settling || !current.id) return;
    const timer = setTimeout(() => {
      desk.track(current).then(
        (next) => setTracked({ ...next }),
        () => setTracked({ ...current }),
      );
    }, pollMs);
    return () => clearTimeout(timer);
  }, [current, settling, desk, pollMs]);

  return (
    <Card
      title={`Receipt · ${Orders.title(transfer)}`}
      tone={outcome === 'unsigned' ? 'bad' : outcome === 'unknown' || settling ? 'warn' : current?.status === 'settled' ? 'ok' : 'accent'}
    >
      <Box justifyContent="space-between">
        <Text bold>{summary}</Text>
        {current ? (
          settling ? (
            <Pill tone="warn">Submitted, still settling</Pill>
          ) : (
            <StatusPill status={current.status} />
          )
        ) : outcome === 'unknown' ? (
          <Pill tone="warn">Outcome unknown</Pill>
        ) : null}
      </Box>
      <Box marginY={1} flexDirection="column">
        <Timeline stages={Orders.stages(outcome, current, look.motion ? ` · ${Math.floor(time / 1000)}s` : '')} />
        {outcome === 'sending' ? (
          <Box marginTop={1}>
            <Meter filled={look.motion ? (frame % 24) + 1 : 8} width={24} tone="accent" />
          </Box>
        ) : null}
      </Box>
      {outcome === 'unsigned' && error ? <Text color={look.tone('bad')}>{Failure.line(error)}</Text> : null}
      {outcome === 'unknown' ? (
        <>
          {error ? <Text dimColor>{`Last answer: ${Failure.line(error).replace(/^\/\S+ still /, '')}`}</Text> : null}
          <Text>
            A signature left this machine and no final answer came back. The payment may or may not have gone through. Retrying with the same key cannot pay
            twice.
          </Text>
        </>
      ) : null}
      {current ? (
        <>
          {current.id ? <Field label="Payment id">{current.id}</Field> : null}
          <Field label="Signed as">{Orders.AUTHORIZATIONS[current.authorization] ?? current.authorization}</Field>
          {current.transactionHash ? <Field label="Transaction">{current.transactionHash}</Field> : null}
          {current.failure ? (
            <Field label="Reason" tone="bad">
              {current.failure}
            </Field>
          ) : null}
        </>
      ) : null}
      <Field label="Request key">{idempotencyKey}</Field>
    </Card>
  );
}
