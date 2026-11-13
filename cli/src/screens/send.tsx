import { randomUUID } from 'node:crypto';
import { useEffect, useRef, useState } from 'react';
import { Box, Text, useAnimation } from 'ink';
import { Decimal, type Contact, type ContactCapabilityOption, type Rail } from '@hevn/dapi-sdk';

import { Form, Load, Select, TextInput, Then, useAction, type ActionState, type Choice } from '../controls.tsx';
import { Amount, Desk, Failure, SendFailure, type AccountRow, type Sent, type Transfer, type TransferRequest } from '../desk.ts';
import { Money } from '../money.ts';
import { useKeymap, useLock, useShell, type Order, type ScreenProps } from '../shell.ts';
import { Card, Field, Meter, Modal, Pill, Steps, Timeline, useLook, useViewport, type Stage } from '../ui.tsx';
import { Describe, StatusPill } from './shared.tsx';

type Target = { kind: 'account'; account: AccountRow } | { kind: 'contact'; contact: Contact };
type PayoutRequest = Extract<TransferRequest, { kind: 'payout' }>;
type Outcome = 'sending' | 'done' | 'unsigned' | 'unknown';

type Step =
  | { at: 'source' }
  | { at: 'target'; source: AccountRow }
  | { at: 'amount'; source: AccountRow; target: Target }
  | { at: 'method'; request: PayoutRequest }
  | { at: 'pricing'; request: TransferRequest }
  | { at: 'checkout'; order: Order; resumed: boolean };

export class Orders {
  static readonly STEPS = ['Source', 'Recipient', 'Amount', 'Review', 'Sign', 'Receipt'];
  static readonly AUTHORIZATIONS: Record<string, string> = {
    debit: 'An exact debit, checked against what you approved',
    intent: 'An order bound to your main account, amount as quoted',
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

  static method(option: ContactCapabilityOption): string {
    const fee = [option.feeBps ? `${option.feeBps / 100}%` : null, option.fixedFee ? `${Money.show(option.fixedFee)} fixed` : null].filter(Boolean).join(' + ');
    return `fee ${fee || 'none'} · min ${Money.show(option.minAmount)}${option.maxAmount ? ` · max ${Money.show(option.maxAmount)}` : ''}`;
  }

  static problem(option: ContactCapabilityOption, request: PayoutRequest): string | null {
    if (!option.available) return option.blockers?.[0]?.message ?? 'This payment method is not available right now';
    if (Decimal.compare(request.amount, option.minAmount) < 0) return `The minimum for this method is ${Money.show(option.minAmount)}`;
    if (option.maxAmount && Decimal.compare(request.amount, option.maxAmount) > 0) return `The maximum for this method is ${Money.show(option.maxAmount)}`;
    if (option.documentsRequired) return 'This method needs a supporting document, which this app cannot attach';
    if (option.memoRequired && !request.paymentReference) return 'This method needs a payment reference. Go back and add one';
    if (option.purposeRequired && !request.purpose) return 'This method needs a purpose. Go back and add one';
    return null;
  }

  static decided(options: ContactCapabilityOption[], request: PayoutRequest): ContactCapabilityOption | null {
    const usable = options.filter((option) => !Orders.problem(option, request));
    const routable = usable.every((option) => option.bankId) && new Set(usable.map((option) => option.bankId)).size === usable.length;
    return usable.length === 1 || (usable.length > 1 && !routable) ? usable[0] : null;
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
        ['Rate', quote.rate],
        ['Fee', `at most ${Money.show(quote.feeAmount)} ${quote.feeCurrency}`],
        ['Arrives', `${quote.estimated ? '≈ ' : ''}${Money.show(quote.toAmount)} ${quote.toCurrency}`],
        ['At least', `${Money.show(quote.minimumToAmount ?? quote.toAmount)} ${quote.toCurrency}`],
      ];
    }
    const { contact, estimate } = transfer;
    rows.push(['To', contact.name], ...Describe.destination(contact).slice(1), ['Amount', `${Money.show(amount)} ${source.token}`]);
    if (transfer.bank) rows.push(['Paid through', Describe.bank(transfer.bank)]);
    if (estimate)
      rows.push(['Fee', `at most ${Money.show(Desk.fees(estimate))}`], ['Recipient gets', `at least ${Money.show(estimate.toAmount)} ${estimate.toCurrency}`]);
    else rows.push(['Fee', 'none'], ['Recipient gets', `${Money.show(amount)} ${source.token}`]);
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
    return Desk.exactDebit(transfer)
      ? `The signature is refused unless it debits exactly ${sum} from this account to the destination above.`
      : `This may be signed as an order bound to your main account. The amount is then ${sum} as quoted by HEVN; it is not re-derived from what is signed.`;
  }

  static confirmation(transfer: Transfer, production: boolean): 'enter' | 'y' | 'amount' {
    return !production ? 'enter' : Desk.exactDebit(transfer) ? 'y' : 'amount';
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
    return [
      { label: 'Verify and sign', state: 'done', note: sent.authorization === 'none' ? 'no signature was asked for' : 'signed what you approved' },
      { label: 'Submit', state: failed ? 'failed' : 'done' },
      {
        label: 'Settle',
        state: sent.status === 'settled' ? 'done' : failed ? 'failed' : 'active',
        note: sent.status === 'settled' ? 'done' : failed ? sent.status : 'waiting for the network',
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
  const { desk, parked } = useShell();
  const sources = Desk.sources(accounts);
  const [step, setStep] = useState<Step>(() => {
    const source = sources.find((row) => row.ref === preset);
    return parked ? { at: 'checkout', order: parked, resumed: true } : source ? { at: 'target', source } : { at: 'source' };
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
            options: (await desk.hevn.own.contacts.capabilities(step.request.contact.id, { amount: step.request.amount })).options ?? [],
            banks: await desk.payoutBanks(step.request.source),
          })}
          placeholder={<Text dimColor>Reading how this recipient can be paid</Text>}
          onCancel={() => setStep({ at: 'target', source: step.request.source })}
        >
          {({ options, banks }) => (
            <Routing
              request={step.request}
              options={options}
              banks={banks}
              onReady={(request) => setStep({ at: 'pricing', request })}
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
          onDone={onDone}
        />
      )}
    </Box>
  );
}

function Routing({
  request,
  options,
  banks,
  onReady,
  onBack,
}: {
  request: PayoutRequest;
  options: ContactCapabilityOption[];
  banks: Rail[];
  onReady: (request: PayoutRequest) => void;
  onBack: () => void;
}) {
  const { go } = useShell();
  const { source, contact } = request;
  const own = source.kind !== 'main' && Boolean(contact.bank);
  const [option, setOption] = useState(() => Orders.decided(options, request));
  const [bank, setBank] = useState<Rail | null>(() => (own && banks.length === 1 ? banks[0] : null));
  const stranded = own && banks.length === 0;
  useKeymap(
    [
      { key: 'd', label: 'request bank details for this account', run: () => go('deposit', source.ref) },
      { key: 'escape', label: 'back', run: onBack },
    ],
    stranded,
  );

  if (stranded) {
    return (
      <Card title="This sub account has no bank account yet" tone="warn">
        <Text>{`A bank payout from ${source.label} must go through a bank account opened on that same sub account, and it has none that is active.`}</Text>
        <Text dimColor>Press d to request bank details for it in Deposit, or pay from the main account instead.</Text>
      </Card>
    );
  }
  if (!option) {
    return (
      <Card title={`How ${contact.name} gets paid`}>
        <Select
          choices={options.map((choice) => ({
            value: choice,
            label: `${choice.method} · ${choice.currency}`,
            hint: Orders.method(choice),
            blocked: Orders.problem(choice, request) ?? undefined,
          }))}
          onSelect={setOption}
          onCancel={onBack}
          empty="This recipient cannot be paid right now"
        />
      </Card>
    );
  }
  if (own && !bank) {
    return (
      <Card title={`Pay through which bank account of ${source.label}`}>
        <Select
          choices={banks.map((rail) => ({ value: rail, label: Describe.bank(rail), hint: rail.requisites?.bankName ?? '' }))}
          onSelect={setBank}
          onCancel={onBack}
        />
      </Card>
    );
  }
  const routed = own ? bank : banks.find((rail) => rail.id === option.bankId);
  return <Then value={option} run={(decided) => onReady({ ...request, option: decided, bank: routed ?? undefined })} />;
}

function Checkout({
  order,
  resumed,
  onStage,
  onBack,
  onDone,
}: {
  order: Order;
  resumed: boolean;
  onStage: (stage: number) => void;
  onBack: () => void;
  onDone: () => void;
}) {
  const { desk, toast, park, go, armMs } = useShell();
  const look = useLook();
  const viewport = useViewport();
  const { transfer, idempotencyKey } = order;
  const action = useAction((key) => desk.send(transfer, key), idempotencyKey);
  const [view, setView] = useState<'review' | 'sign' | 'sent'>(resumed ? 'sent' : 'review');
  const [typed, setTyped] = useState('');
  const openedAt = useRef(0);
  const rows = Orders.rows(transfer);
  const confirmation = Orders.confirmation(transfer, desk.production);
  const posted = action.phase === 'failed' && action.error instanceof SendFailure && action.error.signaturePosted;
  const outcome: Outcome =
    action.phase === 'done' ? 'done' : action.phase === 'running' ? 'sending' : posted || (resumed && action.phase === 'idle') ? 'unknown' : 'unsigned';
  const tone = desk.production ? 'bad' : 'warn';
  const fits = rows.length + 9 <= viewport.rows - (viewport.compact ? 12 : 11);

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
    if (view !== 'sent') return;
    if (outcome === 'unknown') park(order);
    if (outcome === 'done') park(null);
    if (action.phase === 'failed') toast(posted ? 'warn' : 'bad', posted ? 'Outcome unknown. Retry with the same key or check Activity' : 'Nothing was sent');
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
      { key: 'r', label: 'retry with the same key', when: outcome === 'unsigned' || outcome === 'unknown', run: action.start },
      { key: 'escape', label: 'back to review', when: outcome === 'unsigned', run: () => show('review') },
      { key: 'a', label: 'check Activity', when: outcome === 'unknown', run: () => go('activity') },
      { key: 'enter', label: 'new payment', when: outcome === 'done', run: onDone },
    ],
    view === 'sent' && outcome !== 'sending',
  );

  if (view === 'sent') return <Receipt order={order} action={action} outcome={outcome} />;
  if (view === 'sign' && !fits) {
    return (
      <Card title="The terminal is too short to sign" tone={tone}>
        <Text>{`The signing prompt needs ${rows.length + 9 + (viewport.compact ? 12 : 11)} rows to show every detail and this terminal has ${viewport.rows}. Make the window taller, or press Esc.`}</Text>
      </Card>
    );
  }
  if (view === 'sign') {
    const question = desk.production ? `${look.glyph.warn} PRODUCTION, real money · sign with your developer key` : 'Sign with your developer key?';
    return (
      <Modal title={`${question} · ${Orders.title(transfer)}`} tone={tone} width={92} dense>
        <Box flexDirection="column" marginTop={1}>
          {rows.map(([label, value]) => (
            <Field key={label} label={label} width={16}>
              {value}
            </Field>
          ))}
        </Box>
        <Box marginTop={1}>
          <Text color={look.loud(tone)}>{Orders.guarantee(transfer)}</Text>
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
              active={fits}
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
      {rows.map(([label, value]) => (
        <Field key={label} label={label} width={16}>
          {value}
        </Field>
      ))}
      <Box marginTop={1}>
        <Text dimColor>Nothing has been booked or signed yet. Press Enter to open the signing prompt.</Text>
      </Box>
    </Card>
  );
}

function Receipt({ order, action, outcome }: { order: Order; action: ActionState<Sent>; outcome: Outcome }) {
  const { desk, toast } = useShell();
  const look = useLook();
  const { transfer, idempotencyKey } = order;
  const [tracked, setTracked] = useState<Sent | null>(null);
  const { frame, time } = useAnimation({ interval: 150, isActive: look.motion && outcome === 'sending' });
  const sent = outcome === 'done' && action.phase === 'done' ? (tracked ?? action.value) : null;
  const summary = `${Money.show(transfer.amount)} ${transfer.source.token} ${look.glyph.right} ${transfer.kind === 'payout' ? transfer.contact.name : Describe.account(transfer.destination)}`;

  useEffect(() => {
    if (action.phase === 'done')
      toast(
        Describe.tone(action.value.status),
        `${action.value.status === 'settled' ? 'Sent' : Describe.tone(action.value.status) === 'bad' ? 'Failed' : 'Submitted'} ${summary}`,
      );
  }, [action.phase]);
  useEffect(() => {
    if (sent?.status !== 'submitted') return;
    const timer = setTimeout(() => {
      desk.track(sent).then(
        (next) => setTracked({ ...next }),
        () => setTracked({ ...sent }),
      );
    }, 4_000);
    return () => clearTimeout(timer);
  }, [sent, desk]);

  return (
    <Card
      title={`Receipt · ${Orders.title(transfer)}`}
      tone={outcome === 'unsigned' ? 'bad' : outcome === 'unknown' ? 'warn' : sent?.status === 'settled' ? 'ok' : 'accent'}
    >
      <Box justifyContent="space-between">
        <Text bold>{summary}</Text>
        {sent ? <StatusPill status={sent.status} /> : outcome === 'unknown' ? <Pill tone="warn">Outcome unknown</Pill> : null}
      </Box>
      <Box marginY={1} flexDirection="column">
        <Timeline stages={Orders.stages(outcome, sent, look.motion ? ` · ${Math.floor(time / 1000)}s` : '')} />
        {outcome === 'sending' ? (
          <Box marginTop={1}>
            <Meter filled={look.motion ? (frame % 24) + 1 : 8} width={24} tone="accent" />
          </Box>
        ) : null}
      </Box>
      {action.phase === 'failed' && outcome === 'unsigned' ? <Text color={look.tone('bad')}>{Failure.line(action.error)}</Text> : null}
      {action.phase === 'failed' && outcome === 'unknown' ? (
        <Text dimColor>{`Last answer: ${Failure.line(action.error).replace(/^\/\S+ still /, '')}`}</Text>
      ) : null}
      {outcome === 'unknown' ? (
        <Text>
          A signature left this machine and no final answer came back. The payment may or may not have gone through. Retrying with the same key cannot pay
          twice.
        </Text>
      ) : null}
      {sent ? (
        <>
          <Field label="Payment id">{sent.id}</Field>
          <Field label="Signed as">{Orders.AUTHORIZATIONS[sent.authorization] ?? sent.authorization}</Field>
          {sent.mismatch ? (
            <Field label="Check this" tone="warn">
              {`Booked terms differ: ${sent.mismatch}`}
            </Field>
          ) : null}
          {sent.transactionHash ? <Field label="Transaction">{sent.transactionHash}</Field> : null}
          {sent.failure ? (
            <Field label="Reason" tone="bad">
              {sent.failure}
            </Field>
          ) : null}
        </>
      ) : null}
      <Field label="Request key">{idempotencyKey}</Field>
    </Card>
  );
}
