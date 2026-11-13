import { randomUUID } from 'node:crypto';
import { useState } from 'react';
import { Box, Text } from 'ink';
import type { Contact } from '@hevn/dapi-sdk';

import { Form, Load, Select, Submit, useListCursor, type FieldSpec } from '../controls.tsx';
import type { Listing } from '../desk.ts';
import { Format } from '../money.ts';
import { useKeymap, useLock, useShell, type ScreenProps } from '../shell.ts';
import { Card, Field, Table, useViewport } from '../ui.tsx';
import { Describe } from './shared.tsx';

type Kind = 'crypto' | 'bank';
type View =
  | { mode: 'list' }
  | { mode: 'kind' }
  | { mode: 'form'; kind: Kind }
  | { mode: 'saving'; body: Record<string, unknown>; name: string; idempotencyKey: string };

export class RecipientForm {
  static readonly ADDRESS = /^0x[0-9a-fA-F]{40}$/;

  static readonly CRYPTO: FieldSpec[] = [
    { name: 'name', label: 'Name' },
    { name: 'chain', label: 'Network', initial: 'base' },
    { name: 'token', label: 'Token', initial: 'USDC' },
    {
      name: 'address',
      label: 'Address',
      placeholder: '0x…',
      check: (value, values) => (values.chain.trim() !== 'sol' && !RecipientForm.ADDRESS.test(value) ? 'Enter a 0x address of 40 hex characters' : null),
    },
  ];

  static readonly BANK: FieldSpec[] = [
    { name: 'name', label: 'Name' },
    { name: 'method', label: 'Method', initial: 'sepa', placeholder: 'sepa, ach, fedwire, swift…' },
    { name: 'currency', label: 'Currency', initial: 'EUR', check: (value) => (/^[A-Za-z]{3,4}$/.test(value) ? null : 'Use a currency code like EUR') },
    { name: 'iban', label: 'IBAN', optional: true },
    { name: 'accountNumber', label: 'Account number', optional: true },
    { name: 'routingNumber', label: 'Routing number', optional: true },
    { name: 'bic', label: 'BIC / SWIFT', optional: true },
    { name: 'bankName', label: 'Bank name' },
    {
      name: 'holderType',
      label: 'Holder type',
      initial: 'business',
      check: (value) => (value === 'business' || value === 'individual' ? null : 'business or individual'),
    },
    { name: 'holderName', label: 'Holder name', placeholder: 'legal name' },
    {
      name: 'country',
      label: 'Country',
      placeholder: 'two letters, like FR',
      check: (value) => (/^[A-Za-z]{2}$/.test(value) ? null : 'Use a two-letter country code'),
    },
    { name: 'city', label: 'City' },
    { name: 'streetAddress', label: 'Street' },
    { name: 'zip', label: 'Postal code' },
  ];

  static body(kind: Kind, values: Record<string, string>): Record<string, unknown> {
    if (kind === 'crypto') return { name: values.name, crypto: { chain: values.chain, token: values.token, address: values.address } };
    const [firstName, ...rest] = values.holderName.split(' ');
    const holder =
      values.holderType === 'business' ? { type: 'business', businessName: values.holderName } : { type: 'individual', firstName, lastName: rest.join(' ') };
    const fields = Object.fromEntries(
      ['iban', 'accountNumber', 'routingNumber', 'bic'].flatMap((name) => (values[name] ? [[name, values[name].replace(/\s/g, '')]] : [])),
    );
    return {
      name: values.name,
      bank: { method: values.method.toLowerCase(), currency: values.currency.toUpperCase(), fields, holder, bankName: values.bankName },
      address: { country: values.country.toUpperCase(), city: values.city, streetAddress: values.streetAddress, zip: values.zip },
    };
  }
}

export function RecipientsScreen({ intent }: ScreenProps) {
  const { desk, toast } = useShell();
  const [view, setView] = useState<View>(intent === 'new' ? { mode: 'kind' } : { mode: 'list' });
  useLock('flow', view.mode !== 'list');

  if (view.mode === 'kind') {
    return (
      <Card title="New recipient">
        <Select<Kind>
          choices={[
            { value: 'bank', label: 'Bank account', hint: 'Paid by bank transfer' },
            { value: 'crypto', label: 'Crypto address', hint: 'Paid in a token on a network' },
          ]}
          onSelect={(kind) => setView({ mode: 'form', kind })}
          onCancel={() => setView({ mode: 'list' })}
        />
      </Card>
    );
  }
  if (view.mode === 'form') {
    return (
      <Card title={view.kind === 'bank' ? 'New bank recipient' : 'New crypto recipient'}>
        <Form
          fields={view.kind === 'bank' ? RecipientForm.BANK : RecipientForm.CRYPTO}
          onSubmit={(values) => setView({ mode: 'saving', body: RecipientForm.body(view.kind, values), name: values.name, idempotencyKey: randomUUID() })}
          onCancel={() => setView({ mode: 'kind' })}
        />
      </Card>
    );
  }
  if (view.mode === 'saving') {
    return (
      <Card title="New recipient">
        <Submit
          label={`Saving ${view.name}`}
          idempotencyKey={view.idempotencyKey}
          run={(idempotencyKey) => desk.hevn.own.contacts.create(view.body, { idempotencyKey })}
          onDone={(contact) => {
            toast('ok', `Saved recipient ${contact.name}`);
            setView({ mode: 'list' });
          }}
          onCancel={() => setView({ mode: 'list' })}
        />
      </Card>
    );
  }
  return (
    <Load load={() => desk.contacts()} lines={6}>
      {(contacts) => <RecipientList contacts={contacts} onNew={() => setView({ mode: 'kind' })} />}
    </Load>
  );
}

function RecipientList({ contacts, onNew }: { contacts: Listing<Contact>; onNew: () => void }) {
  const viewport = useViewport();
  const { now } = useShell();
  const [index] = useListCursor(contacts.items.length);
  const selected = contacts.items[index];
  useKeymap([{ key: 'n', label: 'new recipient', run: onNew }]);
  return (
    <Box flexDirection="column">
      <Table
        selected={index}
        height={Math.max(4, viewport.rows - 24)}
        empty="No recipients yet. Press n to add one"
        columns={[{ title: 'Name', width: 28 }, { title: 'Type', width: 15 }, { title: 'Destination' }]}
        rows={contacts.items.map((contact) => [contact.name, { text: Describe.contactType(contact), dim: true }, Describe.contact(contact)])}
      />
      {contacts.truncated ? <Text dimColor>{`   Only the first ${contacts.items.length} recipients are listed`}</Text> : null}
      {selected ? (
        <Card title={selected.name}>
          {Describe.destination(selected).map(([label, value]) => (
            <Field key={label} label={label} width={16}>
              {value}
            </Field>
          ))}
          <Text dimColor>{`added ${Format.ago(selected.createdAt, now())}`}</Text>
        </Card>
      ) : null}
    </Box>
  );
}
