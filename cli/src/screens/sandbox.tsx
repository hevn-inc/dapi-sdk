import { randomUUID } from 'node:crypto';
import { useState } from 'react';
import { Text } from 'ink';
import type { Rail } from '@hevn/dapi-sdk';

import { Form, Load, Select, Submit } from '../controls.tsx';
import { Amount, type AccountRow } from '../desk.ts';
import { Money } from '../money.ts';
import { useLock, useShell, type ScreenProps } from '../shell.ts';
import { Card } from '../ui.tsx';
import { Describe } from './shared.tsx';

type Tool = 'faucet' | 'wire' | 'verify';
type View =
  | { mode: 'menu' | 'faucet' | 'wire' }
  | { mode: 'verify'; idempotencyKey: string }
  | { mode: 'faucetAmount'; account: AccountRow }
  | { mode: 'funding'; account: AccountRow; amount: string; idempotencyKey: string }
  | { mode: 'wireForm'; rail: Rail }
  | { mode: 'wiring'; rail: Rail; values: Record<string, string>; idempotencyKey: string };

export class Sandbox {
  static readonly FAUCET_TOKENS = new Set(['USDC', 'EURC', 'RD', 'USDC_ARB']);

  static fundable(accounts: AccountRow[]): AccountRow[] {
    return accounts.filter((row) => row.kind === 'sub' || (row.kind === 'main' && Sandbox.FAUCET_TOKENS.has(row.token)));
  }
}

export function SandboxScreen({ intent }: ScreenProps) {
  const { desk, toast, go } = useShell();
  const [view, setView] = useState<View>(
    intent === 'verify' ? { mode: 'verify', idempotencyKey: randomUUID() } : { mode: intent === 'faucet' || intent === 'wire' ? intent : 'menu' },
  );
  const menu = () => setView({ mode: 'menu' });
  useLock('flow', view.mode !== 'menu');

  if (desk.production) return <Text dimColor>Sandbox tools do not exist in production.</Text>;
  if (view.mode === 'verify') {
    return (
      <Card title="Verify this account">
        <Text dimColor>The sandbox lets you approve your own account. In production HEVN verifies it.</Text>
        <Submit
          label="Approving the account as the sandbox reviewer"
          idempotencyKey={view.idempotencyKey}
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
  if (view.mode === 'faucet') {
    return (
      <Card title="Faucet · credit test funds to">
        <Load load={() => desk.holdings()} lines={4} onCancel={menu}>
          {({ accounts }) => (
            <Select
              choices={Describe.accounts(Sandbox.fundable(accounts))}
              onSelect={(account) => setView({ mode: 'faucetAmount', account })}
              onCancel={menu}
            />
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
          idempotencyKey={view.idempotencyKey}
          run={(idempotencyKey) => desk.faucet(view.account, view.amount, idempotencyKey)}
          onDone={(credit) => {
            toast(credit.status === 'settled' ? 'ok' : 'warn', `Faucet ${credit.status}: ${Money.show(credit.credited ?? credit.amount)} ${credit.token}`);
            menu();
          }}
          onCancel={menu}
        />
      </Card>
    );
  }
  if (view.mode === 'wire') {
    return (
      <Card title="Simulated bank transfer · into">
        <Load load={async () => (await desk.hevn.own.banks.list()).rails.filter((rail) => rail.status === 'active' && rail.id)} lines={4} onCancel={menu}>
          {(rails) => (
            <Select
              choices={rails.map((rail) => ({
                value: rail,
                label: `${rail.product.toUpperCase()} · ${rail.method} · ${rail.currency}`,
                hint: rail.requisites?.bankName ?? '',
              }))}
              onSelect={(rail) => setView({ mode: 'wireForm', rail })}
              onCancel={menu}
              empty="No active bank details yet. Request them in Deposit first"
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
          onCancel={() => setView({ mode: 'wire' })}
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
          idempotencyKey={view.idempotencyKey}
          run={(idempotencyKey) => desk.wire(view.rail.id ?? '', { amount, remitter, paymentReference }, idempotencyKey)}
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
          { value: 'wire', label: 'Simulated bank transfer', hint: 'Play an incoming transfer into your bank details' },
          { value: 'verify', label: 'Verify this account', hint: 'Approve your own account so bank details open. In production HEVN does this' },
        ]}
        onSelect={(tool) => setView(tool === 'verify' ? { mode: 'verify', idempotencyKey: randomUUID() } : { mode: tool })}
      />
    </Card>
  );
}
