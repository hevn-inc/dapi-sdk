import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Box, Text, useAnimation, useApp, useInput, useStdout, useWindowSize } from 'ink';

import { Commands, type Command } from './commands.ts';
import { TextInput } from './controls.tsx';
import { Desk } from './desk.ts';
import { FocusContext, ShellContext, type Hint, type LockKind, type Shell } from './shell.ts';
import { Terminal, type Capabilities } from './terminal.ts';
import { BigText, KeyHint, Look, LookContext, Meter, Modal, Pill, ViewportContext, useLook, type Tone } from './ui.tsx';

export interface AppProps {
  desk: Desk;
  capabilities: Capabilities;
  now?: () => number;
  armMs?: number;
  pollMs?: number;
  start?: { section: string; intent?: string };
}

export class Layout {
  static readonly MIN_COLUMNS = 72;
  static readonly MIN_ROWS = 22;
  static readonly COMPACT_BELOW = 100;
  static readonly RAIL = 20;
  static readonly SPLASH_MS = 1100;
  static readonly TOAST_MS = 4500;
  static readonly ARM_MS = 500;
  static readonly POLL_MS = 4000;
}

export function App({ desk, capabilities, now = Date.now, armMs = Layout.ARM_MS, pollMs = Layout.POLL_MS, start }: AppProps) {
  const look = useMemo(() => new Look(capabilities), [capabilities]);
  const size = useWindowSize();
  const columns = size.columns || 100;
  const rows = size.rows || 30;
  const viewport = useMemo(() => ({ columns, rows, compact: columns < Layout.COMPACT_BELOW }), [columns, rows]);
  const { exit } = useApp();
  const { write } = useStdout();

  const sections = Commands.sections(desk.production);
  const rail = sections.filter((section) => section.rail);
  const commands = Commands.available(desk.production);

  const [route, setRoute] = useState({ section: start?.section ?? 'home', intent: start?.intent, visit: 0 });
  const [overlay, setOverlay] = useState<'palette' | 'keymap' | 'quit' | null>(null);
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState(0);
  const [hints, setHints] = useState<Hint[]>([]);
  const [toasted, setToasted] = useState<{ id: number; tone: Tone; text: string } | null>(null);
  const [locks, setLocks] = useState<Record<LockKind, number>>({ flow: 0, text: 0, modal: 0 });
  const [booted, setBooted] = useState(!capabilities.motion);
  const toastId = useRef(0);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());

  const go = useCallback((section: string, intent?: string) => setRoute((current) => ({ section, intent, visit: current.visit + 1 })), []);
  const toast = useCallback((tone: Tone, text: string) => {
    const id = (toastId.current += 1);
    setToasted({ id, tone, text });
    const timer = setTimeout(() => {
      timers.current.delete(timer);
      setToasted((shown) => (shown?.id === id ? null : shown));
    }, Layout.TOAST_MS);
    timers.current.add(timer);
  }, []);

  const lock = useCallback((kind: LockKind) => {
    setLocks((current) => ({ ...current, [kind]: current[kind] + 1 }));
    return () => setLocks((current) => ({ ...current, [kind]: current[kind] - 1 }));
  }, []);
  const copy = useCallback((text: string) => write(Terminal.clipboard(text)), [write]);
  const shell = useMemo<Shell>(() => ({ desk, now, armMs, pollMs, toast, go, hints: setHints, lock, copy }), [desk, now, armMs, pollMs, toast, go, lock, copy]);

  useEffect(() => {
    const pending = timers.current;
    if (!booted) pending.add(setTimeout(() => setBooted(true), Layout.SPLASH_MS));
    return () => pending.forEach((timer) => clearTimeout(timer));
  }, []);

  const tooSmall = columns < Layout.MIN_COLUMNS || rows < Layout.MIN_ROWS;
  const matches = Commands.search(commands, query);
  const chosen = Math.min(picked, Math.max(0, matches.length - 1));
  const openPalette = () => {
    setQuery('');
    setPicked(0);
    setOverlay('palette');
  };
  const run = (command: Command | undefined) => {
    setOverlay(null);
    if (!command) return;
    if (command.action === 'quit') exit();
    else if (command.action === 'keymap') setOverlay('keymap');
    else if (command.section) go(command.section, command.intent);
  };
  const step = (by: number) => {
    const at = rail.findIndex((section) => section.id === route.section);
    go(rail[(Math.max(0, at) + by + rail.length) % rail.length].id);
  };

  const leave = () => (desk.pending ? setOverlay('quit') : exit());

  useInput((input, key) => {
    if (tooSmall) return key.ctrl && input === 'c' && !desk.pending ? exit() : undefined;
    if (!booted) return setBooted(true);
    if (overlay === 'quit') return input === 'y' ? exit() : setOverlay(null);
    if (key.ctrl && input === 'c') return leave();
    if (overlay === 'keymap') return setOverlay(null);
    if (overlay === 'palette') {
      if (key.escape) setOverlay(null);
      if (key.upArrow) setPicked(Math.max(0, chosen - 1));
      if (key.downArrow || key.tab) setPicked(Math.min(matches.length - 1, chosen + 1));
      return;
    }
    if (locks.modal > 0) return;
    if (key.ctrl && input === 'k') return openPalette();
    if (locks.text > 0) return;
    if (input === '/') return openPalette();
    if (input === '?') return setOverlay('keymap');
    if (input === 'q') return leave();
    if (locks.flow > 0) return;
    const digit = /^[1-9]$/.test(input) ? Number(input) : 0;
    if (digit && rail[digit - 1]) go(rail[digit - 1].id);
    else if (key.tab) step(key.shift ? -1 : 1);
    else if (key.rightArrow) step(1);
    else if (key.leftArrow) step(-1);
  });

  const section = sections.find((item) => item.id === route.section) ?? sections[0];
  const Screen = section.screen;
  const paneHeight = rows - (viewport.compact ? 9 : 8);
  const frame = look.loud('bad');

  return (
    <LookContext.Provider value={look}>
      <ViewportContext.Provider value={viewport}>
        <ShellContext.Provider value={shell}>
          {tooSmall ? (
            <Box width={columns} height={rows} alignItems="center" justifyContent="center" flexDirection="column">
              <Text bold>HEVN needs a larger terminal</Text>
              <Text dimColor>{`At least ${Layout.MIN_COLUMNS}×${Layout.MIN_ROWS}, this one is ${columns}×${rows}. Resize the window to continue.`}</Text>
              {desk.pending ? <Text color={look.tone('warn')}>A payment is in progress and is kept. Nothing is lost by resizing.</Text> : null}
            </Box>
          ) : null}
          {!booted ? (
            tooSmall ? null : (
              <Splash columns={columns} rows={rows} production={desk.production} />
            )
          ) : (
            <Box width={columns} height={rows} flexDirection="column" display={tooSmall ? 'none' : 'flex'}>
              <Box
                borderStyle={look.border}
                borderColor={desk.production ? frame : undefined}
                borderDimColor={!desk.production}
                paddingX={1}
                justifyContent="space-between"
                flexShrink={0}
              >
                <Box gap={2}>
                  <Text bold color={look.accent}>
                    {look.glyph.mark} HEVN
                  </Text>
                  <Text dimColor wrap="truncate">
                    {desk.email}
                  </Text>
                </Box>
                <Box gap={2} flexShrink={0}>
                  <Text bold={desk.production}>{desk.host}</Text>
                  {desk.overrides.length ? <Pill tone="warn">{`custom ${desk.overrides.join(' + ')}`}</Pill> : null}
                  {desk.production ? <Pill tone="bad" loud>{`${look.glyph.warn} PRODUCTION · REAL MONEY`}</Pill> : <Pill tone="ok">sandbox</Pill>}
                </Box>
              </Box>

              {viewport.compact ? (
                <Box paddingX={1} gap={2} flexShrink={0}>
                  {rail.map((item, index) => (
                    <Text
                      key={item.id}
                      bold={item.id === section.id}
                      color={item.id === section.id ? look.accent : undefined}
                      dimColor={item.id !== section.id}
                    >
                      {`${index + 1} ${item.title}`}
                    </Text>
                  ))}
                </Box>
              ) : null}

              <Box height={paneHeight} flexShrink={0}>
                {viewport.compact ? null : (
                  <Box flexDirection="column" width={Layout.RAIL} borderStyle={look.border} borderDimColor flexShrink={0} justifyContent="space-between">
                    <Box flexDirection="column">
                      {rail.map((item, index) => (
                        <Box key={item.id} gap={1}>
                          <Text color={look.accent}>{item.id === section.id ? look.glyph.rail : ' '}</Text>
                          <Text dimColor>{index + 1}</Text>
                          <Text bold={item.id === section.id} color={item.id === section.id ? look.accent : undefined}>
                            {item.title}
                          </Text>
                        </Box>
                      ))}
                    </Box>
                    <Box flexDirection="column" paddingX={1}>
                      <Text dimColor>/ commands</Text>
                      <Text dimColor>? keys</Text>
                    </Box>
                  </Box>
                )}
                <Box flexDirection="column" flexGrow={1} flexBasis={0} borderStyle={look.border} borderDimColor paddingX={1} overflow="hidden">
                  <Box justifyContent="space-between" flexShrink={0}>
                    <Text bold>{section.title}</Text>
                    {overlay ? <Text dimColor>{overlay === 'palette' ? 'Command palette' : overlay === 'quit' ? 'Quit' : 'Keyboard shortcuts'}</Text> : null}
                  </Box>
                  <Box display={overlay ? 'none' : 'flex'} flexDirection="column" flexGrow={1}>
                    <FocusContext.Provider value={!overlay && !tooSmall}>
                      <Screen key={`${section.id}:${route.visit}`} intent={route.intent} />
                    </FocusContext.Provider>
                  </Box>
                  {overlay === 'palette' ? <Palette matches={matches} total={commands.length} chosen={chosen} height={Math.max(4, paneHeight - 10)} /> : null}
                  {overlay === 'quit' && desk.pending ? (
                    <Modal
                      title="A payment is not resolved yet"
                      tone="warn"
                      footer={
                        <KeyHint
                          items={[
                            ['y', 'quit anyway'],
                            ['any other key', 'stay'],
                          ]}
                        />
                      }
                    >
                      <Text>{Desk.summary(desk.pending)}</Text>
                      <Text>{`Request key ${desk.pending.idempotencyKey}`}</Text>
                      <Text dimColor>If you quit, the key is printed on exit. Check Activity before sending this payment again.</Text>
                    </Modal>
                  ) : null}
                  {overlay === 'keymap' ? (
                    <Modal title="Keyboard shortcuts" footer={<Text dimColor>Press any key to close</Text>}>
                      {Commands.keymap(rail.length).map(([keys, label]) => (
                        <Box key={keys} gap={2}>
                          <Box width={18} flexShrink={0}>
                            <Text bold>{keys}</Text>
                          </Box>
                          <Text dimColor>{label}</Text>
                        </Box>
                      ))}
                    </Modal>
                  ) : null}
                </Box>
              </Box>

              <Box height={1} justifyContent="flex-end" paddingX={1} flexShrink={0}>
                {toasted ? (
                  <Text bold color={look.tone(toasted.tone)} wrap="truncate">
                    {`${toasted.tone === 'ok' ? look.glyph.check : toasted.tone === 'bad' ? look.glyph.cross : look.glyph.dot} ${toasted.text}`}
                  </Text>
                ) : null}
              </Box>

              <Box
                borderStyle={look.border}
                borderColor={overlay === 'palette' ? look.accent : desk.production ? frame : undefined}
                borderDimColor={overlay !== 'palette' && !desk.production}
                paddingX={1}
                gap={1}
                flexShrink={0}
              >
                <Text bold color={look.accent}>
                  {look.glyph.pointer}
                </Text>
                {overlay === 'palette' ? (
                  <TextInput
                    value={query}
                    placeholder="type to filter commands"
                    onChange={(text) => {
                      setQuery(text);
                      setPicked(0);
                    }}
                    onSubmit={() => run(matches[chosen])}
                  />
                ) : (
                  <Text dimColor>Press / or Ctrl+K to run a command</Text>
                )}
              </Box>
              <Box paddingX={2} flexShrink={0}>
                <KeyHint
                  items={
                    overlay === 'palette'
                      ? [
                          ['↑↓', 'select'],
                          ['Enter', 'run'],
                          ['Esc', 'close'],
                        ]
                      : locks.flow + locks.text + locks.modal > 0
                        ? hints
                        : [...hints, [`1-${rail.length}`, 'sections'], ['/', 'commands'], ['?', 'keys']]
                  }
                />
              </Box>
            </Box>
          )}
        </ShellContext.Provider>
      </ViewportContext.Provider>
    </LookContext.Provider>
  );
}

function Palette({ matches, total, chosen, height }: { matches: Command[]; total: number; chosen: number; height: number }) {
  const look = useLook();
  const start = Math.max(0, Math.min(chosen - Math.floor(height / 2), matches.length - height));
  return (
    <Modal title="Commands" width={84} footer={<Text dimColor>{`${matches.length} of ${total} commands`}</Text>}>
      {matches.length ? (
        matches.slice(start, start + height).map((command, offset) => {
          const active = start + offset === chosen;
          return (
            <Box key={command.name} gap={1}>
              <Text color={look.accent}>{active ? look.glyph.pointer : ' '}</Text>
              <Box width={13} flexShrink={0}>
                <Text bold={active} color={active ? look.accent : undefined}>{`/${command.name}`}</Text>
              </Box>
              <Box width={24} flexShrink={0}>
                <Text bold={active} wrap="truncate">
                  {command.title}
                </Text>
              </Box>
              <Box flexGrow={1} flexBasis={0}>
                <Text dimColor wrap="truncate">
                  {command.summary}
                </Text>
              </Box>
            </Box>
          );
        })
      ) : (
        <Text dimColor>No command matches</Text>
      )}
    </Modal>
  );
}

function Splash({ columns, rows, production }: { columns: number; rows: number; production: boolean }) {
  const look = useLook();
  const { time } = useAnimation({ interval: 60 });
  const width = 28;
  return (
    <Box width={columns} height={rows} alignItems="center" justifyContent="center" flexDirection="column">
      <BigText text="HEVN" tone="accent" />
      <Box marginTop={1}>
        <Text dimColor>{production ? 'your account · production' : 'your account · sandbox'}</Text>
      </Box>
      <Box marginTop={1}>
        <Meter filled={Math.round((Math.min(time, Layout.SPLASH_MS) / Layout.SPLASH_MS) * width)} width={width} tone={production ? 'bad' : 'accent'} />
      </Box>
      <Text color={production ? look.loud('bad') : undefined} dimColor={!production}>
        {production ? 'Real money moves here' : 'Press any key'}
      </Text>
    </Box>
  );
}
