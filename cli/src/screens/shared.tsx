import { Box, Text } from 'ink';
import type { Contact, Transaction } from '@hevn/dapi-sdk';

import type { Choice } from '../controls.tsx';
import { Load } from '../controls.tsx';
import type { AccountRow, Rail } from '../desk.ts';
import { Flow, Format, Money } from '../money.ts';
import { useShell } from '../shell.ts';
import { Card, Field, Pill, useLook, type Tone } from '../ui.tsx';

export class Describe {
  static readonly STATUS_TONES: Record<string, Tone> = {
    success: 'ok',
    settled: 'ok',
    active: 'ok',
    approved: 'ok',
    verified: 'ok',
    completed: 'ok',
    pending: 'warn',
    submitted: 'warn',
    preparing: 'warn',
    processing: 'warn',
    awaitingFunds: 'warn',
    awaitingSignature: 'warn',
    inReview: 'warn',
    unverified: 'warn',
    rfi: 'warn',
    failed: 'bad',
    rejected: 'bad',
    refunded: 'bad',
    suspended: 'bad',
    closed: 'bad',
    canceled: 'bad',
  };

  static readonly FIELD_NAMES: Record<string, string> = { iban: 'IBAN', bic: 'BIC / SWIFT' };

  static account(row: AccountRow): string {
    return row.kind === 'main' ? `Main account · ${row.token}` : `${row.label} · ${row.token}`;
  }

  static kind(row: AccountRow): string {
    return row.kind === 'main' ? 'Main' : row.kind === 'sub' ? 'Sub account' : 'External';
  }

  static accounts(rows: AccountRow[], group?: string): Choice<AccountRow>[] {
    return rows.map((row) => ({
      value: row,
      label: Describe.account(row),
      hint: row.kind === 'main' ? Format.short(row.address) : `${row.ref}  ${Format.short(row.address)}`,
      right: `${Money.show(row.balance)} ${row.token}`,
      group,
    }));
  }

  static contact(contact: Contact): string {
    if (contact.crypto) return `${contact.crypto.token ?? 'Token'} on ${contact.crypto.chain ?? 'chain'} · ${Format.short(contact.crypto.address)}`;
    if (contact.bank) {
      const bank = contact.bank as { method?: string; currency?: string; bankName?: string | null; fields?: Record<string, unknown> };
      const identifier = bank.fields?.iban ?? bank.fields?.accountNumber ?? '';
      const tail = typeof identifier === 'string' && identifier ? ` · ${Format.short(identifier)}` : '';
      return `Bank transfer · ${bank.method ?? ''} ${bank.currency ?? ''}${bank.bankName ? ` · ${bank.bankName}` : ''}${tail}`;
    }
    return contact.email ? `Email · ${contact.email}` : 'No payment details';
  }

  static destination(contact: Contact): [string, string][] {
    const bank = contact.bank as { method?: string; currency?: string; bankName?: string | null; fields?: Record<string, unknown> } | null | undefined;
    const rows: [string, string][] = [['Type', Describe.contactType(contact)]];
    if (contact.crypto) rows.push(['Address', contact.crypto.address ?? ''], ['Network', `${contact.crypto.chain ?? ''} · ${contact.crypto.token ?? ''}`]);
    for (const [name, value] of Object.entries(bank?.fields ?? {}))
      if (typeof value === 'string' && value) rows.push([Describe.FIELD_NAMES[name] ?? Format.words(name), value]);
    if (bank?.bankName) rows.push(['Bank', bank.bankName]);
    if (bank?.method) rows.push(['Method', `${bank.method} · ${bank.currency ?? ''}`]);
    if (contact.email) rows.push(['Email', contact.email]);
    rows.push(['Recipient id', contact.id]);
    return rows;
  }

  static contactType(contact: Contact): string {
    return contact.crypto ? 'Crypto address' : contact.bank ? 'Bank account' : contact.email ? 'Email' : 'Other';
  }

  static tone(status: string | null | undefined): Tone {
    return Describe.STATUS_TONES[status ?? ''] ?? 'accent';
  }

  static amount(row: Transaction): string {
    const side = Flow.side(row);
    return side ? `${row.isIncome ? '+' : '-'}${Money.show(side.amount)} ${side.currency}` : '';
  }
}

export function StatusPill({ status }: { status: string | null | undefined }) {
  return <Pill tone={Describe.tone(status)}>{Format.words(status ?? 'unknown')}</Pill>;
}

export function ActivityList({ rows, limit }: { rows: Transaction[]; limit: number }) {
  const look = useLook();
  const { now } = useShell();
  if (!rows.length) return <Text dimColor>No transactions yet</Text>;
  return (
    <Box flexDirection="column">
      {rows.slice(0, limit).map((row, index) => (
        <Box key={row.id ?? index} gap={1}>
          <Text color={look.tone(row.status === 'failed' ? 'bad' : row.isIncome ? 'ok' : 'accent')}>{row.isIncome ? look.glyph.down : look.glyph.up}</Text>
          <Box width={16} flexShrink={0}>
            <Text wrap="truncate">{Format.words(row.type)}</Text>
          </Box>
          <Box flexGrow={1} flexBasis={0}>
            <Text dimColor wrap="truncate">
              {row.name ?? row.paymentReference ?? ''}
            </Text>
          </Box>
          <Box flexShrink={0}>
            <Text bold color={look.tone(row.status === 'failed' ? 'bad' : row.isIncome ? 'ok' : undefined)}>
              {Describe.amount(row)}
            </Text>
          </Box>
          <Box width={8} flexShrink={0} justifyContent="flex-end">
            <Text dimColor>{Format.ago(row.time, now())}</Text>
          </Box>
        </Box>
      ))}
    </Box>
  );
}

export function RailCard({ rail }: { rail: Rail }) {
  const { desk } = useShell();
  const requisites = rail.requisites as { holder?: unknown; bankName?: string; fields?: Record<string, unknown>; paymentReference?: string } | null;
  const holder = requisites?.holder as { businessName?: string; firstName?: string; lastName?: string } | undefined;
  const holderName = holder?.businessName ?? [holder?.firstName, holder?.lastName].filter(Boolean).join(' ');
  return (
    <Box flexDirection="column" marginBottom={1}>
      <Box gap={2}>
        <Text bold>{`${rail.product.toUpperCase()} · ${rail.method} · ${rail.currency}`}</Text>
        <StatusPill status={rail.status ?? (rail.opened ? 'preparing' : 'not requested')} />
      </Box>
      {requisites ? (
        <>
          {holderName ? (
            <Field label="Holder" width={16}>
              {holderName}
            </Field>
          ) : null}
          {requisites.bankName ? (
            <Field label="Bank" width={16}>
              {requisites.bankName}
            </Field>
          ) : null}
          {Object.entries(requisites.fields ?? {})
            .filter(([, value]) => typeof value === 'string' && value)
            .map(([name, value]) => (
              <Field key={name} label={Format.words(name)} width={16}>
                {String(value)}
              </Field>
            ))}
          {requisites.paymentReference ? (
            <Field label="Reference" width={16}>
              {requisites.paymentReference}
            </Field>
          ) : null}
        </>
      ) : null}
      {rail.minimumDeposit ? <Field label="Minimum" width={16}>{`${Money.show(String(rail.minimumDeposit))} ${rail.currency}`}</Field> : null}
      {rail.blockers.map((blocker) => (
        <Field key={blocker.code} label="Waits on" width={16} tone="warn">
          {String(blocker.message ?? Format.words(blocker.code))}
        </Field>
      ))}
      {!desk.production &&
      rail.blockers.some((blocker) => /kyb|verif/i.test(`${blocker.code} ${String(blocker.field ?? '')} ${String(blocker.message ?? '')}`)) ? (
        <Text dimColor>Sandbox: verify this account yourself with /verify.</Text>
      ) : null}
    </Box>
  );
}

export function BankDetails({ account, version = 0, ...box }: { account: AccountRow; version?: number; flexGrow?: number; flexBasis?: number }) {
  const { desk } = useShell();
  return (
    <Card title="Bank details" {...box}>
      <Load load={() => desk.banks(account)} lines={3} watch={`${account.ref}:${version}`}>
        {(rails) => {
          const opened = rails.filter((rail) => rail.opened);
          if (!opened.length) return <Text dimColor>No bank details requested for this account yet</Text>;
          return (
            <Box flexDirection="column">
              {opened.map((rail) => (
                <RailCard key={`${rail.product}:${rail.id ?? ''}`} rail={rail} />
              ))}
            </Box>
          );
        }}
      </Load>
    </Card>
  );
}
