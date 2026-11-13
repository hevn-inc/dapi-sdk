import { randomUUID } from 'node:crypto';
import { useState } from 'react';
import { Box, Text } from 'ink';
import type { Rail } from '@hevn/dapi-sdk';

import { Form, Load, Select, Submit, type Choice } from '../controls.tsx';
import { Amount, type AccountRow, type PayinDraft, type PayinTicket } from '../desk.ts';
import { Format, Money } from '../money.ts';
import { useKeymap, useLock, useShell, type ScreenProps } from '../shell.ts';
import { Card, Field, useLook } from '../ui.tsx';
import { BankDetails, Describe, StatusPill } from './shared.tsx';

interface Route {
  currency: string;
  rail?: string;
  originChainId?: string;
}

type View =
  | { mode: 'receive' }
  | { mode: 'product' }
  | { mode: 'requesting'; product: string; idempotencyKey: string }
  | { mode: 'route' }
  | { mode: 'amount'; route: Route }
  | { mode: 'quoting'; draft: PayinDraft; idempotencyKey: string }
  | { mode: 'ticket'; ticket: PayinTicket }
  | { mode: 'arriving'; ticket: PayinTicket; idempotencyKey: string };

export class Routes {
  static choices(account: AccountRow, rails: Rail[], chains: { chain: string; name: string }[]): Choice<Route>[] {
    const banks = account.kind === 'main' ? rails.filter((rail) => rail.status === 'active') : [];
    return [
      ...banks.map((rail) => ({
        value: { currency: rail.currency, rail: rail.method },
        label: `Bank transfer · ${rail.method} · ${rail.currency}`,
        group: 'From a bank',
      })),
      ...chains.map((chain) => ({
        value: { currency: account.token, originChainId: chain.chain },
        label: `${account.token} from ${chain.name}`,
        group: 'From another network',
      })),
    ];
  }
}

export function DepositScreen({ intent }: ScreenProps) {
  const { desk } = useShell();
  const [ref, setRef] = useState<string | undefined>(intent);
  return (
    <Load load={() => desk.holdings()} lines={6}>
      {({ accounts }) => {
        const account = accounts.find((row) => row.ref === ref);
        return account ? (
          <Receive account={account} onBack={() => setRef(undefined)} />
        ) : (
          <Card title="Deposit into">
            <Select choices={Describe.accounts(accounts.filter((row) => row.kind !== 'external'))} onSelect={(row) => setRef(row.ref)} />
          </Card>
        );
      }}
    </Load>
  );
}

function Receive({ account, onBack }: { account: AccountRow; onBack: () => void }) {
  const { desk, toast, copy } = useShell();
  const look = useLook();
  const [view, setView] = useState<View>({ mode: 'receive' });
  const [version, setVersion] = useState(0);
  const home = () => setView({ mode: 'receive' });
  useLock('flow', view.mode !== 'receive');
  const ticket = view.mode === 'ticket' ? view.ticket : null;
  useKeymap(
    [
      {
        key: 'c',
        label: 'copy address',
        when: Boolean(account.address),
        run: () => {
          copy(account.address ?? '');
          toast('ok', 'Address sent to the clipboard');
        },
      },
      { key: 'b', label: 'request bank details', run: () => setView({ mode: 'product' }) },
      { key: 'p', label: 'price an incoming transfer', run: () => setView({ mode: 'route' }) },
      { key: 'escape', label: 'back', run: onBack },
    ],
    view.mode === 'receive',
  );
  useKeymap(
    [
      { key: 's', label: 'simulate arrival', when: !desk.production, run: () => ticket && setView({ mode: 'arriving', ticket, idempotencyKey: randomUUID() }) },
      { key: 'escape', label: 'done', run: home },
    ],
    view.mode === 'ticket',
  );

  if (view.mode === 'product') {
    return (
      <Card title="Request bank details">
        <Load load={() => desk.bankDetails(account)} lines={3} onCancel={home}>
          {(rails) => (
            <Select
              choices={rails
                .filter((rail) => !rail.opened)
                .map((rail) => ({
                  value: rail.product,
                  label: `${rail.product.toUpperCase()} · ${rail.method} · ${rail.currency}`,
                  hint: `fee ${rail.feeBps / 100}%`,
                }))}
              onSelect={(product) => setView({ mode: 'requesting', product, idempotencyKey: randomUUID() })}
              onCancel={home}
              empty="Every available product is already requested for this account"
            />
          )}
        </Load>
      </Card>
    );
  }
  if (view.mode === 'requesting') {
    return (
      <Card title="Request bank details">
        <Submit
          idempotencyKey={view.idempotencyKey}
          label={`Requesting ${view.product.toUpperCase()} details`}
          run={(idempotencyKey) => desk.requestBankDetails(account, view.product, idempotencyKey)}
          onDone={(rail) => {
            toast(
              rail.blockers.length ? 'warn' : 'ok',
              rail.blockers.length
                ? `Requested. Waits on: ${rail.blockers[0].message}`
                : `Bank details requested · ${Format.words(rail.status ?? 'preparing')}`,
            );
            setVersion(version + 1);
            home();
          }}
          onCancel={home}
        />
      </Card>
    );
  }
  if (view.mode === 'route') {
    return (
      <Card title="How will the money arrive?">
        <Load
          load={async () =>
            Routes.choices(
              account,
              await desk.bankDetails(account),
              (await desk.hevn.catalog.chains()).chains.filter((chain) => !chain.settlement),
            )
          }
          lines={3}
          onCancel={home}
        >
          {(choices) => (
            <Select
              choices={choices}
              onSelect={(route) => setView({ mode: 'amount', route })}
              onCancel={home}
              empty="No way to price an incoming transfer for this account"
            />
          )}
        </Load>
      </Card>
    );
  }
  if (view.mode === 'amount') {
    const { route } = view;
    return (
      <Card title="Incoming transfer">
        <Form
          fields={[{ name: 'amount', label: `Amount in ${route.currency}`, money: true, placeholder: '0.00', check: (value) => Amount.problem(value) }]}
          onSubmit={({ amount }) => setView({ mode: 'quoting', draft: { destination: account, amount, ...route }, idempotencyKey: randomUUID() })}
          onCancel={() => setView({ mode: 'route' })}
        />
      </Card>
    );
  }
  if (view.mode === 'quoting') {
    return (
      <Card title="Incoming transfer">
        <Submit
          idempotencyKey={view.idempotencyKey}
          label="Pricing the transfer"
          run={(idempotencyKey) => desk.payin(view.draft, idempotencyKey)}
          onDone={(ticket) => setView({ mode: 'ticket', ticket })}
          onCancel={home}
        />
      </Card>
    );
  }
  if (view.mode === 'arriving') {
    return (
      <Card title="Sandbox · simulate arrival">
        <Submit
          idempotencyKey={view.idempotencyKey}
          label="Playing the payer's transfer"
          run={(idempotencyKey) => desk.completePayin(view.ticket.payin.id, idempotencyKey)}
          onDone={(credit) => {
            toast('ok', `Sandbox credited ${Money.show(credit.credited ?? credit.amount)} ${credit.token}`);
            home();
          }}
          onCancel={() => setView({ mode: 'ticket', ticket: view.ticket })}
        />
      </Card>
    );
  }
  if (view.mode === 'ticket') {
    const { payin, instructions } = view.ticket;
    return (
      <Card title="Payment instructions" aside={<StatusPill status={payin.status} />} tone="accent">
        <Field label="Send">{`${Money.show(instructions.amount)} ${instructions.currency}`}</Field>
        <Field label="Arrives">{`${Money.show(payin.quote.settlementAmount)} ${account.token}`}</Field>
        {payin.quote.feeAmount ? <Field label="Fee">{`${Money.show(payin.quote.feeAmount)} ${payin.quote.feeCurrency ?? ''}`}</Field> : null}
        {instructions.address ? <Field label="To address">{instructions.address}</Field> : null}
        {instructions.chainId ? <Field label="Network">{instructions.chainId}</Field> : null}
        {instructions.memo ? <Field label="Memo">{instructions.memo}</Field> : null}
        {instructions.requisites?.bankName ? <Field label="Bank">{instructions.requisites.bankName}</Field> : null}
        {Object.entries(instructions.requisites?.fields ?? {})
          .filter(([, value]) => typeof value === 'string' && value)
          .map(([name, value]) => (
            <Field key={name} label={Format.words(name)}>
              {String(value)}
            </Field>
          ))}
        {instructions.paymentReference ? (
          <Field label="Reference" tone="warn">
            {instructions.paymentReference}
          </Field>
        ) : null}
        {instructions.expiresAt ? <Field label="Valid until">{instructions.expiresAt}</Field> : null}
        <Text dimColor>Give these to the payer exactly as shown, reference included.</Text>
      </Card>
    );
  }
  return (
    <Box flexDirection="column">
      <Card title={`Deposit into ${Describe.account(account)}`} tone="accent">
        <Field label="Address">
          <Text bold color={look.accent}>
            {account.address ?? 'not available yet'}
          </Text>
        </Field>
        <Field label="Network">Base</Field>
        <Field label="Accepts">{`${account.token} sent on Base arrives here directly`}</Field>
      </Card>
      <BankDetails account={account} version={version} />
    </Box>
  );
}
