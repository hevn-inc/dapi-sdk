import { useState } from 'react';
import { Box, Text } from 'ink';
import type { AccountId, SubAccountAsset } from '@hevn/dapi-sdk';

import { Form, Load, Select, Submit, useListCursor } from '../controls.tsx';
import type { AccountRow, Holdings } from '../desk.ts';
import { Format, Money } from '../money.ts';
import { useKeymap, useLock, useShell, type ScreenProps } from '../shell.ts';
import { Card, Field, Table, useLook, useViewport } from '../ui.tsx';
import { ActivityList, BankDetails, Describe } from './shared.tsx';

type View =
  | { mode: 'list' }
  | { mode: 'detail'; ref: string }
  | { mode: 'label' }
  | { mode: 'asset'; label: string }
  | { mode: 'opening'; label: string; asset: SubAccountAsset };

export function AccountsScreen({ intent }: ScreenProps) {
  const { desk, toast } = useShell();
  const [view, setView] = useState<View>(intent === 'new' ? { mode: 'label' } : { mode: 'list' });
  useLock('flow', view.mode !== 'list' && view.mode !== 'detail');

  if (view.mode === 'label') {
    return (
      <Card title="Open a sub account">
        <Text dimColor>
          A sub account is a separate balance inside your account with its own address. The label identifies it, for example your customer id.
        </Text>
        <Box marginTop={1}>
          <Form
            fields={[
              {
                name: 'label',
                label: 'Label',
                placeholder: 'investor-1042',
                check: (value) => (value.length > 64 ? 'Keep the label under 64 characters' : null),
              },
            ]}
            onSubmit={({ label }) => setView({ mode: 'asset', label })}
            onCancel={() => setView({ mode: 'list' })}
          />
        </Box>
      </Card>
    );
  }
  if (view.mode === 'asset') {
    return (
      <Card title={`Token for ${view.label}`}>
        <Text dimColor>The token is chosen once and never changes.</Text>
        <Select<SubAccountAsset>
          choices={[
            { value: 'USDC', label: 'USDC', hint: 'US dollar token' },
            { value: 'RD', label: 'RD', hint: 'Yield-bearing dollar token' },
          ]}
          onSelect={(asset) => setView({ mode: 'opening', label: view.label, asset })}
          onCancel={() => setView({ mode: 'label' })}
        />
      </Card>
    );
  }
  if (view.mode === 'opening') {
    return (
      <Card title="Open a sub account">
        <Submit
          label={`Opening ${view.label} in ${view.asset}`}
          idempotencyKey={`${view.label}:${view.asset}`}
          run={() => desk.hevn.own.accounts.open({ label: view.label, asset: view.asset })}
          onDone={(account) => {
            toast('ok', `Opened ${account.label ?? view.label} · ${account.asset}`);
            setView({ mode: 'detail', ref: account.accountId });
          }}
          onCancel={() => setView({ mode: 'list' })}
        />
      </Card>
    );
  }
  return (
    <Load load={() => desk.holdings()} lines={6} watch={view.mode}>
      {(holdings) => {
        const account = view.mode === 'detail' ? holdings.accounts.find((row) => row.ref === view.ref) : undefined;
        return account ? (
          <AccountDetail account={account} onBack={() => setView({ mode: 'list' })} />
        ) : (
          <AccountList holdings={holdings} onOpen={(row) => setView({ mode: 'detail', ref: row.ref })} onNew={() => setView({ mode: 'label' })} />
        );
      }}
    </Load>
  );
}

function AccountList({ holdings, onOpen, onNew }: { holdings: Holdings; onOpen: (row: AccountRow) => void; onNew: () => void }) {
  const viewport = useViewport();
  const { accounts } = holdings;
  const [index] = useListCursor(accounts.length);
  useKeymap([
    { key: 'enter', label: 'open', when: Boolean(accounts[index]), run: () => onOpen(accounts[index]) },
    { key: 'n', label: 'new sub account', run: onNew },
  ]);
  return (
    <Box flexDirection="column">
      <Table
        selected={index}
        height={viewport.rows - 15}
        columns={[
          { title: 'Account' },
          { title: 'Type', width: 12 },
          { title: 'Token', width: 9 },
          { title: 'Address', width: 13 },
          { title: 'Balance', fit: true, right: true },
        ]}
        rows={accounts.map((row) => [
          row.label,
          { text: Describe.kind(row), dim: true },
          row.token,
          { text: Format.short(row.address), dim: true },
          { text: Money.show(row.balance), bold: true },
        ])}
      />
      {holdings.truncated ? <Text dimColor>{`   Only the first ${accounts.length} accounts are listed`}</Text> : null}
    </Box>
  );
}

function AccountDetail({ account, onBack }: { account: AccountRow; onBack: () => void }) {
  const look = useLook();
  const viewport = useViewport();
  const { desk, go, copy, toast } = useShell();
  useKeymap([
    {
      key: 'c',
      label: 'copy address',
      when: Boolean(account.address),
      run: () => {
        copy(account.address ?? '');
        toast('ok', 'Address sent to the clipboard');
      },
    },
    { key: 'd', label: 'deposit', run: () => go('deposit', account.ref) },
    { key: 's', label: 'send', run: () => go('send', account.ref) },
    { key: 'escape', label: 'back', run: onBack },
  ]);
  return (
    <Box flexDirection="column">
      <Card title={Describe.account(account)} tone="accent">
        <Box gap={2} alignItems="flex-end">
          <Text bold color={look.accent}>
            {Money.show(account.balance)}
          </Text>
          <Text dimColor>{account.token}</Text>
        </Box>
        <Field label="Type">{Describe.kind(account)}</Field>
        <Field label="Address">{account.address ?? 'not available yet'}</Field>
        <Field label="Network">Base</Field>
        {account.kind === 'main' ? null : <Field label="Account id">{account.ref}</Field>}
      </Card>
      <Box flexDirection={viewport.compact ? 'column' : 'row'} gap={viewport.compact ? 0 : 1}>
        <BankDetails account={account} flexGrow={1} flexBasis={viewport.compact ? undefined : 0} />
        <Card title="Recent activity" flexGrow={1} flexBasis={viewport.compact ? undefined : 0}>
          <Load
            load={() => desk.hevn.own.transactions.list({ accountId: account.kind === 'main' ? undefined : (account.ref as AccountId), limit: 8 })}
            lines={3}
            watch={account.ref}
          >
            {(page) => <ActivityList rows={page.items} limit={Math.max(3, viewport.rows - 24)} />}
          </Load>
        </Card>
      </Box>
    </Box>
  );
}
