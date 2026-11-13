import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Box, Text } from 'ink';

import { Failure } from './desk.ts';
import { Money } from './money.ts';
import { useKeymap, useLock } from './shell.ts';
import { Card, Skeleton, Spinner, useLook } from './ui.tsx';

export function TextInput({
  value,
  onChange,
  onSubmit,
  onReject,
  placeholder,
  money,
  active = true,
}: {
  value: string;
  onChange: (value: string) => void;
  onSubmit?: (value: string) => void;
  onReject?: () => void;
  placeholder?: string;
  money?: boolean;
  active?: boolean;
}) {
  useLock('text', active);
  useKeymap(
    [
      { key: 'enter', run: () => onSubmit?.(value) },
      { key: 'backspace', run: () => onChange(value.slice(0, -1)) },
      {
        key: 'text',
        run: (input) => {
          const typed = input.replace(/[\r\n\t]/g, '');
          const next = money ? Money.typed(value, typed) : value + typed;
          if (next === null) onReject?.();
          else if (typed) onChange(next);
        },
      },
    ],
    active,
  );
  return (
    <Text>
      {money ? Money.group(value) : value}
      {active ? <Text inverse> </Text> : null}
      {!value && placeholder ? <Text dimColor> {placeholder}</Text> : null}
    </Text>
  );
}

export function useListCursor(length: number, active = true): [number, (index: number) => void] {
  const [index, setIndex] = useState(0);
  const bounded = Math.max(0, Math.min(index, length - 1));
  useKeymap(
    [
      { key: 'up', run: () => setIndex(Math.max(0, bounded - 1)) },
      { key: 'down', run: () => setIndex(Math.min(length - 1, bounded + 1)), hint: '↑↓', label: 'select' },
    ],
    active && length > 0,
  );
  return [bounded, setIndex];
}

export interface Choice<T> {
  value: T;
  label: string;
  hint?: string;
  right?: string;
  group?: string;
  blocked?: string;
}

export function Select<T>({
  choices,
  onSelect,
  onCancel,
  height = 10,
  empty = 'Nothing to choose from',
}: {
  choices: Choice<T>[];
  onSelect: (value: T) => void;
  onCancel?: () => void;
  height?: number;
  empty?: string;
}) {
  const look = useLook();
  const [index] = useListCursor(choices.length);
  const chosen = choices[index];
  useKeymap([
    { key: 'enter', label: 'choose', when: Boolean(chosen && !chosen.blocked), run: () => onSelect(chosen.value) },
    { key: 'escape', label: 'back', when: Boolean(onCancel), run: () => onCancel?.() },
  ]);
  if (!choices.length) return <Text dimColor>{empty}</Text>;
  const start = Math.max(0, Math.min(index - Math.floor(height / 2), choices.length - height));
  const labelWidth = Math.min(44, Math.max(...choices.map((choice) => choice.label.length))) + 2;
  return (
    <Box flexDirection="column">
      {start > 0 ? <Text dimColor>{`  ${look.glyph.up} ${start} more`}</Text> : null}
      {choices.slice(start, start + height).map((choice, offset) => {
        const position = start + offset;
        const active = position === index;
        const heading = choice.group && choice.group !== choices[position - 1]?.group ? choice.group : null;
        return (
          <Box key={position} flexDirection="column">
            {heading ? <Text dimColor>{heading.toUpperCase()}</Text> : null}
            <Box gap={1}>
              <Text color={look.accent}>{active ? look.glyph.pointer : ' '}</Text>
              <Box width={labelWidth} flexShrink={0}>
                <Text bold={active} color={active ? look.accent : undefined} dimColor={Boolean(choice.blocked)} wrap="truncate">
                  {choice.label}
                </Text>
              </Box>
              <Box flexGrow={1} flexBasis={0}>
                <Text dimColor wrap="truncate">
                  {choice.blocked ?? choice.hint ?? ''}
                </Text>
              </Box>
              {choice.right ? (
                <Box flexShrink={0}>
                  <Text bold={active}>{choice.right}</Text>
                </Box>
              ) : null}
            </Box>
          </Box>
        );
      })}
      {choices.length > start + height ? <Text dimColor>{`  ${look.glyph.down} ${choices.length - start - height} more`}</Text> : null}
    </Box>
  );
}

export interface FieldSpec {
  name: string;
  label: string;
  placeholder?: string;
  initial?: string;
  optional?: boolean;
  money?: boolean;
  check?: (value: string, values: Record<string, string>) => string | null;
}

export function Form({ fields, onSubmit, onCancel }: { fields: FieldSpec[]; onSubmit: (values: Record<string, string>) => void; onCancel: () => void }) {
  const look = useLook();
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(fields.map((field) => [field.name, field.initial ?? ''])));
  const [index, setIndex] = useState(0);
  const [notice, setNotice] = useState<'pressed' | 'rejected' | null>(null);
  const field = fields[index];
  const value = values[field.name].trim();
  const problem = value ? (field.check?.(value, values) ?? null) : field.optional ? null : 'Required';
  const visible = [
    notice === 'rejected' ? 'That was not entered. Use digits and a dot for decimals, no commas, like 1250.50. Check the amount.' : null,
    value || notice === 'pressed' ? problem : null,
  ];
  const width = Math.max(...fields.map((spec) => spec.label.length)) + 2;
  const previous = () => {
    setNotice(null);
    if (index > 0) setIndex(index - 1);
  };
  useKeymap([
    { key: 'enter', label: index < fields.length - 1 ? 'next field' : 'continue', run: () => undefined },
    { key: 'up', label: 'previous field', when: index > 0, run: previous },
    { key: 'escape', label: 'back', run: () => (index > 0 ? previous() : onCancel()) },
  ]);

  const submit = () => {
    if (notice === 'rejected') return setNotice(null);
    if (problem) return setNotice('pressed');
    setNotice(null);
    const cleaned = { ...values, [field.name]: value };
    setValues(cleaned);
    if (index < fields.length - 1) setIndex(index + 1);
    else onSubmit(cleaned);
  };

  return (
    <Box flexDirection="column">
      {fields.map((spec, position) => (
        <Box key={spec.name} flexDirection="column">
          <Box gap={1}>
            <Text color={position < index ? look.tone('ok') : look.accent} dimColor={position > index}>
              {position < index ? look.glyph.check : position === index ? look.glyph.pointer : look.glyph.ring}
            </Text>
            <Box width={width} flexShrink={0}>
              <Text bold={position === index} dimColor={position > index}>
                {spec.label}
              </Text>
            </Box>
            {position === index ? (
              <TextInput
                value={values[spec.name]}
                money={spec.money}
                placeholder={spec.placeholder ?? (spec.optional ? 'optional' : undefined)}
                onChange={(text) => {
                  if (notice !== 'rejected' || text.length < values[spec.name].length) setNotice(null);
                  setValues({ ...values, [spec.name]: text });
                }}
                onReject={() => setNotice('rejected')}
                onSubmit={submit}
              />
            ) : (
              <Text dimColor={position > index}>{spec.money ? Money.group(values[spec.name]) : values[spec.name]}</Text>
            )}
          </Box>
          {position === index
            ? visible.map((line) =>
                line ? (
                  <Text key={line} color={look.tone('warn')}>
                    {`${' '.repeat(width + 3)}${line}`}
                  </Text>
                ) : null,
              )
            : null}
        </Box>
      ))}
    </Box>
  );
}

export function Load<T>({
  load,
  children,
  lines = 4,
  watch = '',
  placeholder,
  onCancel,
}: {
  load: () => Promise<T>;
  children: (value: T, reload: () => void) => ReactNode;
  lines?: number;
  watch?: string;
  placeholder?: ReactNode;
  onCancel?: () => void;
}) {
  const [state, setState] = useState<{ value?: T; error?: unknown; loaded: boolean }>({ loaded: false });
  const [tick, setTick] = useState(0);
  const latest = useRef(load);
  latest.current = load;
  const reload = useCallback(() => setTick((count) => count + 1), []);

  useEffect(() => {
    let current = true;
    latest.current().then(
      (value) => current && setState({ value, loaded: true }),
      (error: unknown) => current && setState({ error, loaded: true }),
    );
    return () => {
      current = false;
    };
  }, [tick, watch]);

  useKeymap(
    [
      {
        key: 'r',
        label: 'try again',
        run: () => {
          setState({ loaded: false });
          reload();
        },
      },
      { key: 'escape', label: 'back', when: Boolean(onCancel), run: () => onCancel?.() },
    ],
    state.error !== undefined,
  );
  useKeymap([{ key: 'escape', when: Boolean(onCancel), run: () => onCancel?.() }], !state.loaded);

  if (state.error !== undefined) {
    return (
      <Card title="Could not load" tone="bad">
        <Text>{Failure.line(state.error)}</Text>
      </Card>
    );
  }
  if (!state.loaded) return <>{placeholder ?? <Skeleton lines={lines} />}</>;
  return <>{children(state.value as T, reload)}</>;
}

export function Then<T>({ value, run }: { value: T; run: (value: T) => void }) {
  const latest = useRef(run);
  latest.current = run;
  useEffect(() => latest.current(value), [value]);
  return null;
}

export type ActionState<T> = { phase: 'idle' | 'running' } | { phase: 'done'; value: T } | { phase: 'failed'; error: unknown };

export function useAction<T>(run: () => Promise<T>): ActionState<T> & { start: () => void } {
  const [state, setState] = useState<ActionState<T>>({ phase: 'idle' });
  const latest = useRef(run);
  latest.current = run;
  const inFlight = useRef(false);
  const start = useCallback(() => {
    if (inFlight.current) return;
    inFlight.current = true;
    setState({ phase: 'running' });
    latest
      .current()
      .then(
        (value) => setState({ phase: 'done', value }),
        (error: unknown) => setState({ phase: 'failed', error }),
      )
      .finally(() => {
        inFlight.current = false;
      });
  }, []);
  return { ...state, start };
}

export function Submit<T>({ label, run, onDone, onCancel }: { label: string; run: () => Promise<T>; onDone: (value: T) => void; onCancel: () => void }) {
  const look = useLook();
  const action = useAction(run);
  const { start } = action;
  const finish = useRef(onDone);
  finish.current = onDone;
  const outcome = action.phase === 'done' ? action.value : undefined;
  useEffect(() => start(), [start]);
  useEffect(() => {
    if (action.phase === 'done') finish.current(outcome as T);
  }, [action.phase, outcome]);
  useLock('modal', action.phase === 'running' || action.phase === 'idle');
  useKeymap(
    [
      { key: 'r', label: 'retry the same request', run: start },
      { key: 'escape', label: 'back', run: onCancel },
    ],
    action.phase === 'failed',
  );

  if (action.phase === 'failed') {
    return (
      <Text color={look.tone('bad')}>
        {look.glyph.cross} {Failure.line(action.error)}
      </Text>
    );
  }
  return (
    <Box gap={1}>
      <Spinner />
      <Text>{label}</Text>
    </Box>
  );
}
