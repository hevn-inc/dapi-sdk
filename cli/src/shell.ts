import { createContext, useContext, useEffect, useRef, type Dispatch, type SetStateAction } from 'react';
import { useInput, type Key } from 'ink';

import type { Desk, Transfer } from './desk.ts';
import type { Tone } from './ui.tsx';

export type LockKind = 'flow' | 'text' | 'modal';
export type Hint = [string, string];

export interface ScreenProps {
  intent?: string;
}

export interface Order {
  transfer: Transfer;
  idempotencyKey: string;
}

export interface Binding {
  key: string;
  run: (input: string) => void;
  label?: string;
  hint?: string;
  when?: boolean;
}

export interface Shell {
  desk: Desk;
  now: () => number;
  armMs: number;
  sections: number;
  parked: Order | null;
  park: (order: Order | null) => void;
  toast: (tone: Tone, text: string) => void;
  go: (section: string, intent?: string) => void;
  hints: Dispatch<SetStateAction<Hint[]>>;
  lock: (kind: LockKind) => () => void;
  copy: (text: string) => void;
}

export const ShellContext = createContext<Shell | null>(null);
export const FocusContext = createContext(true);

export class Keymap {
  static readonly DISPLAY: Record<string, string> = { enter: 'Enter', escape: 'Esc', up: '↑', down: '↓', tab: 'Tab', backspace: 'Backspace' };

  static name(input: string, key: Key): string {
    if (key.return) return 'enter';
    if (key.escape) return 'escape';
    if (key.upArrow) return 'up';
    if (key.downArrow) return 'down';
    if (key.leftArrow) return 'left';
    if (key.rightArrow) return 'right';
    if (key.tab) return 'tab';
    if (key.backspace || key.delete) return 'backspace';
    if (key.ctrl || key.meta) return 'control';
    return input;
  }

  static find(bindings: Binding[], name: string): Binding | undefined {
    const typed = !(name in Keymap.DISPLAY) && !['left', 'right', 'control'].includes(name);
    return bindings.find((binding) => binding.key === name) ?? (typed ? bindings.find((binding) => binding.key === 'text') : undefined);
  }
}

export function useShell(): Shell {
  const shell = useContext(ShellContext);
  if (!shell) throw new Error('The screen is rendered outside the app shell');
  return shell;
}

export function useKeymap(bindings: Binding[], active = true): void {
  const { hints } = useShell();
  const on = useContext(FocusContext) && active;
  const live = bindings.filter((binding) => binding.when !== false);
  const labelled = live.filter((binding) => binding.label);
  const latest = useRef(labelled);
  latest.current = labelled;
  const signature = on ? labelled.map((binding) => `${binding.hint ?? binding.key} ${binding.label}`).join('|') : '';

  useInput((input, key) => Keymap.find(live, Keymap.name(input, key))?.run(input), { isActive: on });
  useEffect(() => {
    if (!signature) return;
    const mine = latest.current.map((binding): Hint => [binding.hint ?? Keymap.DISPLAY[binding.key] ?? binding.key, binding.label ?? '']);
    hints(mine);
    return () => hints((current) => (current === mine ? [] : current));
  }, [hints, signature]);
}

export function useLock(kind: LockKind, active = true): void {
  const { lock } = useShell();
  useEffect(() => (active ? lock(kind) : undefined), [active, kind, lock]);
}
