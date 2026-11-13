import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { Box, Text, useAnimation, type BoxProps } from 'ink';
import type { MoneyAmount } from '@hevn/dapi-sdk';

import { Money } from './money.ts';
import type { Capabilities } from './terminal.ts';

export type Tone = 'accent' | 'ok' | 'bad' | 'warn';

export class Look {
  static readonly UNICODE = {
    dot: '●',
    ring: '○',
    active: '◉',
    check: '✓',
    cross: '✗',
    up: '↑',
    down: '↓',
    right: '→',
    pointer: '❯',
    mark: '◆',
    rail: '▌',
    shade: '░',
    block: '█',
    line: '─',
    pipe: '│',
    warn: '▲',
    bars: [' ', '▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'],
    spin: ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'],
  };

  static readonly ASCII: typeof Look.UNICODE = {
    dot: '*',
    ring: 'o',
    active: '@',
    check: '+',
    cross: 'x',
    up: '^',
    down: 'v',
    right: '->',
    pointer: '>',
    mark: '#',
    rail: '|',
    shade: '.',
    block: '#',
    line: '-',
    pipe: '|',
    warn: '!',
    bars: [' ', '_', '_', '.', '-', '-', '=', '=', '#'],
    spin: ['|', '/', '-', '\\'],
  };

  static readonly COLORS: Record<Tone, string> = { accent: '#63A4DA', ok: '#43B79B', bad: '#E76A54', warn: '#E38A44' };
  static readonly LOUD = '#FF6041';

  static readonly FONT: Record<string, [string, string, string]> = {
    '0': ['█▀█', '█ █', '▀▀▀'],
    '1': ['▀█ ', ' █ ', '▀▀▀'],
    '2': ['▀▀█', '█▀▀', '▀▀▀'],
    '3': ['▀▀█', ' ▀█', '▀▀▀'],
    '4': ['█ █', '▀▀█', '  ▀'],
    '5': ['█▀▀', '▀▀█', '▀▀▀'],
    '6': ['█▀▀', '█▀█', '▀▀▀'],
    '7': ['▀▀█', '  █', '  ▀'],
    '8': ['█▀█', '█▀█', '▀▀▀'],
    '9': ['█▀█', '▀▀█', '▀▀▀'],
    '.': [' ', ' ', '▀'],
    ',': [' ', ' ', '▘'],
    '-': ['   ', '▀▀▀', '   '],
    ' ': [' ', ' ', ' '],
    H: ['█ █', '█▀█', '▀ ▀'],
    E: ['█▀▀', '█▀▀', '▀▀▀'],
    V: ['█ █', '█ █', ' ▀ '],
    N: ['█▄ █', '█ ▀█', '▀  ▀'],
  };

  readonly color: boolean;
  readonly unicode: boolean;
  readonly motion: boolean;

  constructor(capabilities: Capabilities) {
    this.color = capabilities.color;
    this.unicode = capabilities.unicode;
    this.motion = capabilities.motion;
  }

  get glyph(): typeof Look.UNICODE {
    return this.unicode ? Look.UNICODE : Look.ASCII;
  }

  get border(): 'round' | 'classic' {
    return this.unicode ? 'round' : 'classic';
  }

  get heavy(): 'double' | 'classic' {
    return this.unicode ? 'double' : 'classic';
  }

  get accent(): string | undefined {
    return this.tone('accent');
  }

  tone(tone: Tone | undefined): string | undefined {
    return this.color && tone ? Look.COLORS[tone] : undefined;
  }

  loud(tone: Tone): string | undefined {
    return this.color ? (tone === 'bad' ? Look.LOUD : Look.COLORS[tone]) : undefined;
  }
}

export interface Viewport {
  columns: number;
  rows: number;
  compact: boolean;
}

export const LookContext = createContext(new Look({ color: true, unicode: true, motion: false }));
export const ViewportContext = createContext<Viewport>({ columns: 100, rows: 30, compact: false });

export function useLook(): Look {
  return useContext(LookContext);
}

export function useViewport(): Viewport {
  return useContext(ViewportContext);
}

export function useCountUp(value: MoneyAmount): MoneyAmount {
  const look = useLook();
  const steps = 14;
  const [target, setTarget] = useState(value);
  const [done, setDone] = useState(!look.motion);
  if (target !== value) {
    setTarget(value);
    setDone(!look.motion);
  }
  const { frame } = useAnimation({ interval: 45, isActive: !done });
  useEffect(() => {
    if (!done && frame >= steps) setDone(true);
  }, [done, frame]);
  if (done) return value;
  try {
    return Money.portion(value, Math.min(frame, steps), steps);
  } catch {
    return value;
  }
}

export function Card({ title, aside, tone, children, ...box }: { title?: string; aside?: ReactNode; tone?: Tone; children?: ReactNode } & BoxProps) {
  const look = useLook();
  return (
    <Box flexDirection="column" borderStyle={look.border} borderColor={look.tone(tone)} borderDimColor={!tone} paddingX={1} {...box}>
      {title ? (
        <Box justifyContent="space-between">
          <Text bold color={look.tone(tone) ?? look.accent} wrap="truncate">
            {title.toUpperCase()}
          </Text>
          {aside}
        </Box>
      ) : null}
      {children}
    </Box>
  );
}

export function Pill({ tone, loud, children }: { tone: Tone; loud?: boolean; children: string }) {
  const look = useLook();
  if (!loud) {
    return (
      <Text color={look.tone(tone)}>
        {look.glyph.dot} {children}
      </Text>
    );
  }
  return look.color ? <Text bold color="#FFFFFF" backgroundColor={look.loud(tone)}>{` ${children} `}</Text> : <Text bold inverse>{` ${children} `}</Text>;
}

export function KeyHint({ items }: { items: [string, string][] }) {
  return (
    <Text wrap="truncate">
      {items.map(([keys, label], index) => (
        <Text key={keys + label}>
          {index ? '   ' : ''}
          <Text bold>{keys}</Text>
          <Text dimColor> {label}</Text>
        </Text>
      ))}
    </Text>
  );
}

export function Field({ label, width = 14, tone, children }: { label: string; width?: number; tone?: Tone; children: ReactNode }) {
  const look = useLook();
  return (
    <Box>
      <Box width={width} flexShrink={0}>
        <Text dimColor>{label}</Text>
      </Box>
      <Text color={look.tone(tone)}>{children}</Text>
    </Box>
  );
}

export type Cell = string | { text: string; tone?: Tone; dim?: boolean; bold?: boolean };

export interface Column {
  title: string;
  width?: number;
  fit?: boolean;
  right?: boolean;
}

export function Table({
  columns,
  rows,
  selected,
  height = 10,
  empty = 'Nothing here yet',
}: {
  columns: Column[];
  rows: Cell[][];
  selected?: number;
  height?: number;
  empty?: string;
}) {
  const look = useLook();
  const text = (cell: Cell | undefined) => (typeof cell === 'string' ? cell : (cell?.text ?? ''));
  const widths = columns.map((column, index) => (column.fit ? Math.max(column.title.length, ...rows.map((row) => text(row[index]).length)) : column.width));
  const start = Math.max(0, (selected ?? 0) - height + 1);
  const line = (cells: Cell[], key: string, active: boolean, header: boolean) => (
    <Box key={key} gap={2}>
      <Box width={1} flexShrink={0}>
        <Text color={look.accent}>{active ? look.glyph.pointer : ' '}</Text>
      </Box>
      {columns.map((column, index) => {
        const cell = cells[index];
        const style: { tone?: Tone; dim?: boolean; bold?: boolean } = typeof cell === 'string' || !cell ? {} : cell;
        const sized = widths[index] === undefined ? { flexGrow: 1, flexBasis: 0 } : { width: widths[index], flexShrink: 0 };
        return (
          <Box key={column.title} justifyContent={column.right ? 'flex-end' : 'flex-start'} {...sized}>
            <Text wrap="truncate" bold={active || style.bold} dimColor={header || style.dim} color={look.tone(style.tone)}>
              {text(cell)}
            </Text>
          </Box>
        );
      })}
    </Box>
  );
  return (
    <Box flexDirection="column">
      {line(
        columns.map((column) => column.title.toUpperCase()),
        'header',
        false,
        true,
      )}
      {rows.length ? (
        rows.slice(start, start + height).map((row, index) => line(row, `row-${start + index}`, start + index === selected, false))
      ) : (
        <Text dimColor>{`   ${empty}`}</Text>
      )}
      {rows.length > start + height ? <Text dimColor>{`   ${look.glyph.down} ${rows.length - start - height} more`}</Text> : null}
    </Box>
  );
}

export function Modal({
  title,
  tone = 'accent',
  width = 68,
  dense,
  footer,
  children,
}: {
  title: string;
  tone?: Tone;
  width?: number;
  dense?: boolean;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const look = useLook();
  const viewport = useViewport();
  const color = look.loud(tone);
  const space = dense ? 0 : 1;
  return (
    <Box flexGrow={1} alignItems="center" justifyContent="center">
      <Box flexDirection="column" width={Math.min(width, viewport.columns - 6)} borderStyle={look.heavy} borderColor={color} paddingX={2} paddingY={space}>
        <Text bold color={color}>
          {title}
        </Text>
        <Box flexDirection="column" marginTop={space}>
          {children}
        </Box>
        {footer ? <Box marginTop={space}>{footer}</Box> : null}
      </Box>
    </Box>
  );
}

export function Skeleton({ lines = 3, width = 44 }: { lines?: number; width?: number }) {
  const look = useLook();
  const { frame } = useAnimation({ interval: 120, isActive: look.motion });
  const shapes = [1, 0.62, 0.84, 0.46, 0.73];
  return (
    <Box flexDirection="column">
      {Array.from({ length: lines }, (_, index) => (
        <Text key={index} dimColor={!look.motion || frame % (lines + 2) !== index}>
          {look.glyph.shade.repeat(Math.max(4, Math.round(width * shapes[index % shapes.length])))}
        </Text>
      ))}
    </Box>
  );
}

export function BigText({ text, tone }: { text: string; tone?: Tone }) {
  const look = useLook();
  const glyphs = [...text].map((character) => Look.FONT[character]);
  if (!look.unicode || glyphs.some((glyph) => !glyph)) {
    return (
      <Text bold color={look.tone(tone)}>
        {text}
      </Text>
    );
  }
  return (
    <Box flexDirection="column" flexShrink={0}>
      {[0, 1, 2].map((row) => (
        <Text key={row} color={look.tone(tone)} wrap="truncate">
          {glyphs.map((glyph) => glyph[row]).join(' ')}
        </Text>
      ))}
    </Box>
  );
}

export function BigNumber({ value, tone = 'accent' }: { value: MoneyAmount; tone?: Tone }) {
  return <BigText text={Money.show(useCountUp(value))} tone={tone} />;
}

export function Sparkline({ levels, tone }: { levels: number[]; tone?: Tone }) {
  const look = useLook();
  return <Text color={look.tone(tone)}>{levels.map((level) => look.glyph.bars[Math.max(0, Math.min(8, level))]).join('')}</Text>;
}

export function Meter({ filled, width, tone }: { filled: number; width: number; tone?: Tone }) {
  const look = useLook();
  const on = Math.max(0, Math.min(width, filled));
  return (
    <Text>
      <Text color={look.tone(tone)}>{look.glyph.block.repeat(on)}</Text>
      <Text dimColor>{look.glyph.shade.repeat(width - on)}</Text>
    </Text>
  );
}

export function Spinner() {
  const look = useLook();
  const { frame } = useAnimation({ interval: 80, isActive: look.motion });
  return <Text color={look.accent}>{look.glyph.spin[frame % look.glyph.spin.length]}</Text>;
}

export function Steps({ steps, current }: { steps: string[]; current: number }) {
  const look = useLook();
  const viewport = useViewport();
  if (viewport.compact) {
    return (
      <Box gap={2}>
        <Meter filled={current + 1} width={steps.length} tone="accent" />
        <Text bold>{`Step ${current + 1} of ${steps.length} · ${steps[current]}`}</Text>
      </Box>
    );
  }
  return (
    <Text wrap="truncate">
      {steps.map((step, index) => {
        const glyph = index < current ? look.glyph.check : index === current ? look.glyph.active : look.glyph.ring;
        return (
          <Text key={step}>
            {index ? <Text dimColor>{` ${look.glyph.line.repeat(2)} `}</Text> : null}
            <Text color={index < current ? look.tone('ok') : index === current ? look.accent : undefined} bold={index === current} dimColor={index > current}>
              {glyph} {step}
            </Text>
          </Text>
        );
      })}
    </Text>
  );
}

export interface Stage {
  label: string;
  state: 'done' | 'active' | 'pending' | 'failed' | 'unknown';
  note?: string;
}

export function Timeline({ stages }: { stages: Stage[] }) {
  const look = useLook();
  const tones: Record<Stage['state'], Tone | undefined> = { done: 'ok', active: 'accent', pending: undefined, failed: 'bad', unknown: 'warn' };
  return (
    <Box flexDirection="column">
      {stages.map((stage, index) => (
        <Box key={stage.label} flexDirection="column">
          {index ? <Text dimColor>{look.glyph.pipe}</Text> : null}
          <Box gap={1}>
            {stage.state === 'active' ? (
              <Spinner />
            ) : (
              <Text color={look.tone(tones[stage.state])} dimColor={stage.state === 'pending'}>
                {stage.state === 'done' ? look.glyph.check : stage.state === 'failed' ? look.glyph.cross : stage.state === 'unknown' ? '?' : look.glyph.ring}
              </Text>
            )}
            <Box width={16} flexShrink={0}>
              <Text
                bold={stage.state !== 'pending'}
                dimColor={stage.state === 'pending'}
                color={stage.state === 'failed' || stage.state === 'unknown' ? look.tone(tones[stage.state]) : undefined}
              >
                {stage.label}
              </Text>
            </Box>
            {stage.note ? <Text dimColor>{stage.note}</Text> : null}
          </Box>
        </Box>
      ))}
    </Box>
  );
}
