import { useEffect, useState } from 'react';
import { Box, Text } from 'ink';
import type { Transaction } from '@hevn/dapi-sdk';

import { TextInput, useListCursor } from '../controls.tsx';
import { Failure } from '../desk.ts';
import { Flow, Format, Money } from '../money.ts';
import { useKeymap, useShell } from '../shell.ts';
import { Card, Field, Skeleton, Table, useLook, useViewport } from '../ui.tsx';
import { Describe, StatusPill } from './shared.tsx';

export interface ActivityFilter {
  q?: string;
  incomeOnly?: boolean;
}

export class Ledger {
  static fileName(now: number): string {
    return `hevn-activity-${new Date(now).toISOString().replace(/[-:]/g, '').slice(0, 15)}.csv`;
  }

  static summary(filter: ActivityFilter): string {
    const parts = [filter.q ? `matching "${filter.q}"` : null, filter.incomeOnly ? 'incoming only' : null].filter(Boolean);
    return parts.length ? parts.join(' · ') : 'all transactions';
  }
}

export function ActivityScreen() {
  const { desk, toast, now } = useShell();
  const look = useLook();
  const viewport = useViewport();
  const [filter, setFilter] = useState<ActivityFilter>({});
  const [rows, setRows] = useState<Transaction[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [typing, setTyping] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [index, setIndex] = useListCursor(rows?.length ?? 0, typing === null);
  const selected = rows?.[index];

  const load = (next: ActivityFilter, from?: string) => {
    setBusy(true);
    desk.hevn.own.transactions
      .list({ ...next, limit: 25, offset: from ? Number(from) : 0 })
      .then((page) => {
        setRows((current) => (from && current ? [...current, ...page.transactions] : page.transactions));
        setCursor(page.transactions.length === 25 ? String((from ? Number(from) : 0) + 25) : null);
      })
      .catch((error: unknown) => {
        setRows((current) => current ?? []);
        toast('bad', Failure.line(error));
      })
      .finally(() => setBusy(false));
  };
  const apply = (next: ActivityFilter) => {
    setFilter(next);
    setIndex(0);
    load(next);
  };
  useEffect(() => load({}), []);

  const exportCsv = () => {
    setBusy(true);
    desk.hevn.own.transactions
      .export({ ...filter, format: 'csv' }, Ledger.fileName(now()))
      .then(
        (path) => toast('ok', `Exported to ${path}`),
        (error: unknown) => toast('bad', Failure.line(error)),
      )
      .finally(() => setBusy(false));
  };
  useKeymap(
    [
      { key: 'f', label: 'search', run: () => setTyping(filter.q ?? '') },
      { key: 'i', label: filter.incomeOnly ? 'show all' : 'incoming only', run: () => apply({ ...filter, incomeOnly: filter.incomeOnly ? undefined : true }) },
      { key: 'n', label: 'more', when: Boolean(cursor) && !busy, run: () => load(filter, cursor ?? undefined) },
      { key: 'e', label: 'export CSV', when: !busy, run: exportCsv },
    ],
    typing === null,
  );
  useKeymap([{ key: 'escape', label: 'cancel search', run: () => setTyping(null) }], typing !== null);

  return (
    <Box flexDirection="column">
      <Box gap={2} marginBottom={1}>
        <Text dimColor>Showing</Text>
        {typing === null ? (
          <Text bold>{Ledger.summary(filter)}</Text>
        ) : (
          <Box gap={1}>
            <Text color={look.accent}>search</Text>
            <TextInput
              value={typing}
              onChange={setTyping}
              placeholder="counterparty, reference, amount"
              onSubmit={(text) => {
                setTyping(null);
                apply({ ...filter, q: text.trim() || undefined });
              }}
            />
          </Box>
        )}
        {busy ? <Text dimColor>loading…</Text> : null}
      </Box>
      {rows === null ? (
        <Skeleton lines={8} width={Math.min(90, viewport.columns - 30)} />
      ) : (
        <Table
          selected={index}
          height={Math.max(4, viewport.rows - 22)}
          empty="No transactions match"
          columns={[
            { title: 'When', width: 10 },
            { title: '', width: 1 },
            { title: 'Type', width: 16 },
            { title: 'Counterparty' },
            { title: 'Amount', fit: true, right: true },
            { title: 'Status', width: 9 },
          ]}
          rows={rows.map((row) => [
            { text: Format.ago(row.time, now()), dim: true },
            { text: row.isIncome ? look.glyph.down : look.glyph.up, tone: row.isIncome ? 'ok' : 'accent' },
            Format.words(row.type),
            row.name ?? row.paymentReference ?? '',
            { text: Describe.amount(row), bold: true, tone: row.status === 'failed' ? 'bad' : row.isIncome ? 'ok' : undefined },
            { text: Format.words(row.status), tone: Describe.tone(row.status) },
          ])}
        />
      )}
      {rows && cursor ? <Text dimColor>{`   press n to load more`}</Text> : null}
      {selected ? (
        <Card title={`${Format.words(selected.type)} · ${selected.id ?? ''}`} aside={<StatusPill status={selected.status} />}>
          <Field label="Amount">{`${Describe.amount(selected)}${selected.fee ? ` · fee ${Money.show(selected.fee.amount)} ${selected.fee.currency}` : ''}`}</Field>
          {selected.to && selected.from && Flow.side(selected) !== selected.to ? (
            <Field label="Delivered">{`${Money.show(selected.to.amount)} ${selected.to.currency}`}</Field>
          ) : null}
          {selected.name ? <Field label="Counterparty">{selected.name}</Field> : null}
          {selected.paymentReference ? <Field label="Reference">{selected.paymentReference}</Field> : null}
          {selected.accountId ? <Field label="Account">{selected.accountId}</Field> : null}
          {selected.txHash ? <Field label="Transaction">{selected.txHash}</Field> : null}
          <Field label="Created">{selected.time}</Field>
        </Card>
      ) : null}
    </Box>
  );
}
