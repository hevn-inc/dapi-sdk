import { Box, Text } from 'ink';
import { Decimal, type Transaction } from '@hevn/dapi-sdk';

import { Load } from '../controls.tsx';
import type { AccountRow, Holdings } from '../desk.ts';
import { Flow, Format, Money } from '../money.ts';
import { useKeymap, useShell } from '../shell.ts';
import { BigNumber, Card, Meter, Skeleton, Sparkline, useLook, useViewport } from '../ui.tsx';
import { ActivityList, Describe, StatusPill } from './shared.tsx';

export class Breakdown {
  static readonly BAR = 14;

  static byToken(accounts: AccountRow[]): { token: string; balance: string; usd: string; filled: number }[] {
    const tokens = [...new Set(accounts.map((row) => row.token))];
    const rows = tokens.map((token) => {
      const held = accounts.filter((row) => row.token === token);
      return { token, balance: Money.sum(held.map((row) => row.balance)), usd: Money.sum(held.map((row) => row.usd ?? '0')) };
    });
    const total = Decimal.toUnits(Money.sum(rows.map((row) => row.usd)), 18);
    return rows
      .filter((row) => Decimal.compare(row.balance, '0') > 0)
      .sort((left, right) => Decimal.compare(right.usd, left.usd))
      .map((row) => ({ ...row, filled: total > 0n ? Number((Decimal.toUnits(row.usd, 18) * BigInt(Breakdown.BAR) + total - 1n) / total) : 0 }));
  }
}

export function HomeScreen() {
  const { desk } = useShell();
  return (
    <Load load={async () => ({ holdings: await desk.holdings(), page: await desk.hevn.own.transactions.list({ limit: 50 }) })} placeholder={<HomeSkeleton />}>
      {({ holdings, page }, reload) => <Dashboard overview={holdings} recent={page.items} reload={reload} />}
    </Load>
  );
}

export function HomeSkeleton() {
  const viewport = useViewport();
  return (
    <Box flexDirection="column">
      <Card title="Total balance">
        <Skeleton lines={3} width={36} />
      </Card>
      <Card title="Accounts">
        <Skeleton lines={3} width={Math.min(80, viewport.columns - 30)} />
      </Card>
    </Box>
  );
}

function Dashboard({ overview, recent, reload }: { overview: Holdings; recent: Transaction[]; reload: () => void }) {
  const look = useLook();
  const viewport = useViewport();
  const { now } = useShell();
  useKeymap([{ key: 'r', label: 'refresh', run: reload }]);

  const tokens = Breakdown.byToken(overview.accounts);
  const flow = Flow.series(recent, now());
  const width = viewport.columns - (viewport.compact ? 4 : 26);
  const showCards = viewport.rows >= 32;
  const perRow = Math.max(1, Math.floor((width - 11) / 21));
  const main = overview.accounts.filter((row) => row.kind === 'main' && Decimal.compare(row.balance, '0') > 0);
  const others = overview.accounts.filter((row) => row.kind !== 'main');
  const cards = others.slice(0, perRow - 1);
  const hidden = others.length - cards.length;
  const activityRows = Math.max(3, viewport.rows - (viewport.compact ? 12 : 11) - 8 - (showCards ? 6 : 0) - 3);

  return (
    <Box flexDirection="column">
      <Box flexDirection={viewport.compact ? 'column' : 'row'} gap={viewport.compact ? 0 : 1} flexShrink={0}>
        <Card
          title="Total balance"
          aside={<StatusPill status={overview.profile.kybStatus ?? 'unknown'} />}
          flexGrow={1}
          flexBasis={viewport.compact ? undefined : 0}
          flexShrink={0}
        >
          <Box gap={2} alignItems="flex-end" marginTop={1}>
            <BigNumber value={overview.totalUsd} />
            <Text dimColor>USD</Text>
          </Box>
          <Text
            dimColor
            wrap="truncate"
          >{`${overview.accounts.length}${overview.truncated ? '+' : ''} accounts · ${overview.profile.name ?? overview.profile.id}`}</Text>
        </Card>
        {viewport.compact ? null : (
          <Card title="By token" width={44}>
            {tokens.length ? (
              tokens.slice(0, 4).map((row) => (
                <Box key={row.token} gap={1}>
                  <Box width={9} flexShrink={0}>
                    <Text bold>{row.token}</Text>
                  </Box>
                  <Meter filled={row.filled} width={Breakdown.BAR} tone="accent" />
                  <Box flexGrow={1} justifyContent="flex-end" flexShrink={0}>
                    <Text>{Money.show(row.balance)}</Text>
                  </Box>
                </Box>
              ))
            ) : (
              <Text dimColor>No balances yet</Text>
            )}
          </Card>
        )}
      </Box>

      {showCards ? (
        <Box gap={1} flexShrink={0}>
          <Card flexGrow={1} flexBasis={0}>
            <Text bold wrap="truncate">
              Main account
            </Text>
            {main.slice(0, 2).map((row) => (
              <Box key={row.ref} justifyContent="space-between">
                <Text dimColor>{row.token}</Text>
                <Text bold color={look.accent}>
                  {Money.show(row.balance)}
                </Text>
              </Box>
            ))}
            {main.length > 2 ? (
              <Text dimColor>{`+${main.length - 2} more tokens`}</Text>
            ) : (
              <Text dimColor>{Format.short(main[0]?.address ?? overview.profile.baseSmartWallet)}</Text>
            )}
            {main.length < 2 ? <Text> </Text> : null}
          </Card>
          {cards.map((row) => (
            <Card key={row.ref} flexGrow={1} flexBasis={0}>
              <Text bold wrap="truncate">
                {row.label}
              </Text>
              <Text dimColor wrap="truncate">{`${Describe.kind(row)} · ${row.token}`}</Text>
              <Text bold color={look.accent}>
                {Money.show(row.balance)}
              </Text>
              <Text dimColor>{Format.short(row.address)}</Text>
            </Card>
          ))}
          {hidden > 0 ? (
            <Box width={10} alignItems="center" justifyContent="center">
              <Text dimColor>{`+${hidden} more`}</Text>
            </Box>
          ) : null}
        </Box>
      ) : null}

      <Box gap={1} flexShrink={0}>
        <Card title="Recent activity" flexGrow={1} flexBasis={0}>
          <ActivityList rows={recent} limit={activityRows} />
        </Card>
        {flow && !viewport.compact ? (
          <Card title={`${flow.currency} flow · ${flow.days}d`} width={34}>
            <Box gap={1}>
              <Text color={look.tone('ok')}>{look.glyph.down} In </Text>
              <Sparkline levels={flow.incoming} tone="ok" />
            </Box>
            <Box justifyContent="flex-end">
              <Text bold>{`+${Money.show(flow.totalIn)}`}</Text>
            </Box>
            <Box gap={1}>
              <Text color={look.accent}>{look.glyph.up} Out</Text>
              <Sparkline levels={flow.outgoing} tone="accent" />
            </Box>
            <Box justifyContent="flex-end">
              <Text bold>{`-${Money.show(flow.totalOut)}`}</Text>
            </Box>
            <Text dimColor>from the latest transactions</Text>
          </Card>
        ) : null}
      </Box>
    </Box>
  );
}
