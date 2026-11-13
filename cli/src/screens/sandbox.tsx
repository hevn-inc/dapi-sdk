import { randomUUID } from 'node:crypto';
import { useState } from 'react';
import { Text } from 'ink';
import type { Rail } from '@hevn/dapi-sdk';

import { Form, Load, Select, Submit } from '../controls.tsx';
import { Amount, Desk, type AccountRow } from '../desk.ts';
import { Money } from '../money.ts';
import { useLock, useShell, type ScreenProps } from '../shell.ts';
import { Card } from '../ui.tsx';
import { Describe } from './shared.tsx';

type Tool = 'faucet' | 'wire' | 'verify';
type View =
  | { mode: 'menu' | Tool }
  | { mode: 'faucetAmount'; account: AccountRow }
  | { mode: 'funding'; account: AccountRow; amount: string; idempotencyKey: string }
  | { mode: 'wireBank'; account: AccountRow }
  | { mode: 'wireForm'; rail: Rail }
  | { mode: 'wiring'; rail: Rail; values: Record<string, string>; idempotencyKey: string };

export function SandboxScreen({ intent }: ScreenProps) {
  const { desk, toast, go } = useShell();
  const [view, setView] = useState<View>({ mode: intent === 'faucet' || intent === 'wire' || intent === 'verify' ? intent : 'menu' });
  const menu = () => setView({ mode: 'menu' });
  useLock('flow', view.mode !== 'menu');

  if (desk.production) return <Text dimColor>Sandbox tools do not exist in production.</Text>;
  if (view.mode === 'verify') {
    return (
      <Card title="Verify this account">
        <Text dimColor>The sandbox lets you approve your own account. In production HEVN verifies it.</Text>
        <Submit
          label="Approving the account as the sandbox reviewer"
          run={() => desk.verify()}
          onDone={() => {
            toast('ok', 'Account verified. Requested bank details are opening');
            go('deposit');
          }}
          onCancel={menu}
        />
      </Card>
    );
  }
  if (view.mode === 'faucet' || view.mode === 'wire') {
    const next = view.mode === 'faucet' ? 'faucetAmount' : 'wireBank';
    return (
      <Card title={view.mode === 'faucet' ? 'Faucet · credit test funds to' : 'Simulated bank transfer · into an account of'}>
        <Load load={() => desk.holdings()} lines={4} onCancel={menu}>
          {({ accounts }) => (
            <Select choices={Describe.accounts(Desk.sources(accounts))} onSelect={(account) => setView({ mode: next, account })} onCancel={menu} />
          )}
        </Load>
      </Card>
    );
  }
  if (view.mode === 'faucetAmount') {
    return (
      <Card title={`Faucet · ${Describe.account(view.account)}`}>
        <Form
          fields={[{ name: 'amount', label: `Amount in ${view.account.token}`, money: true, initial: '1', check: (value) => Amount.problem(value) }]}
          onSubmit={({ amount }) => setView({ mode: 'funding', account: view.account, amount, idempotencyKey: randomUUID() })}
          onCancel={() => setView({ mode: 'faucet' })}
        />
      </Card>
    );
  }
  if (view.mode === 'funding') {
    return (
      <Card title="Faucet">
        <Submit
          label={`Sending ${Money.show(view.amount)} ${view.account.token} of test funds`}
          run={() => desk.faucet(view.account, view.amount, view.idempotencyKey)}
          onDone={(credit) => {
            toast(credit.status === 'settled' ? 'ok' : 'warn', `Faucet ${credit.status}: ${Money.show(credit.credited ?? credit.amount)} ${credit.token}`);
            menu();
          }}
          onCancel={menu}
        />
      </Card>
    );
  }
  if (view.mode === 'wireBank') {
    return (
      <Card title={`Simulated bank transfer · into ${Describe.account(view.account)}`}>
        <Load
          load={async () => (await desk.banks(view.account)).filter((rail) => rail.status === 'active' && rail.id)}
          lines={4}
          onCancel={() => setView({ mode: 'wire' })}
        >
          {(rails) => (
            <Select
              choices={rails.map((rail) => ({ value: rail, label: Desk.bankLabel(rail), hint: rail.requisites?.bankName ?? '' }))}
              onSelect={(rail) => setView({ mode: 'wireForm', rail })}
              onCancel={() => setView({ mode: 'wire' })}
              empty="This account has no active bank details yet. Request them in Deposit first"
            />
          )}
        </Load>
      </Card>
    );
  }
  if (view.mode === 'wireForm') {
    return (
      <Card title={`Simulated ${view.rail.method} transfer in ${view.rail.currency}`}>
        <Form
          fields={[
            { name: 'amount', label: `Amount in ${view.rail.currency}`, money: true, placeholder: '0.00', check: (value) => Amount.problem(value) },
            { name: 'remitter', label: 'Sender name', initial: 'ACME GmbH' },
            { name: 'paymentReference', label: 'Reference', initial: 'INV-1001' },
          ]}
          onSubmit={(values) => setView({ mode: 'wiring', rail: view.rail, values, idempotencyKey: randomUUID() })}
          onCancel={menu}
        />
      </Card>
    );
  }
  if (view.mode === 'wiring') {
    const { amount, remitter, paymentReference } = view.values;
    return (
      <Card title="Simulated bank transfer">
        <Submit
          label={`Playing a ${view.rail.method} transfer of ${Money.show(amount)} ${view.rail.currency}`}
          run={() => desk.wire(view.rail.id ?? '', { amount, remitter, paymentReference }, view.idempotencyKey)}
          onDone={(credit) => {
            toast(
              credit.status === 'settled' ? 'ok' : 'warn',
              `Transfer ${credit.status}: credited ${Money.show(credit.credited ?? credit.amount)} ${credit.token}`,
            );
            menu();
          }}
          onCancel={menu}
        />
      </Card>
    );
  }
  return (
    <Card title="Sandbox tools">
      <Text dimColor>Test money only. None of this exists in production.</Text>
      <Select<Tool>
        choices={[
          { value: 'faucet', label: 'Faucet', hint: 'Credit test tokens to the main account or a sub account' },
          { value: 'wire', label: 'Simulated bank transfer', hint: 'Play an incoming transfer into the bank details of an account' },
          { value: 'verify', label: 'Verify this account', hint: 'Approve your own account so bank details open. In production HEVN does this' },
        ]}
        onSelect={(tool) => setView({ mode: tool })}
      />
    </Card>
  );
}
