import { stripVTControlCharacters } from 'node:util';
import { render } from 'ink-testing-library';

import { NOW } from '../../_tests/fixtures.ts';
import { DemoBackend, type DemoOptions } from '../fixtures/demo.ts';
import { App } from '../src/app.tsx';
import type { Desk } from '../src/desk.ts';
import type { Capabilities } from '../src/terminal.ts';

export interface StageOptions {
  columns?: number;
  rows?: number;
  armMs?: number;
  start?: { section: string; intent?: string };
  demo?: DemoOptions;
  capabilities?: Partial<Capabilities>;
  prepare?: (backend: DemoBackend) => void;
}

export class Stage {
  static readonly NOW = NOW;
  static readonly KEYS = { enter: '\r', escape: '\u001B', up: '\u001B[A', down: '\u001B[B', tab: '\t', backspace: '\u007F', ctrlK: '\u000B', ctrlC: '\u0003' };

  readonly backend: DemoBackend;
  readonly desk: Desk;
  readonly view: ReturnType<typeof render>;
  readonly size: { columns: number; rows: number };

  constructor(options: StageOptions = {}) {
    const { desk, backend } = DemoBackend.desk({ now: () => Stage.NOW, confirmDeadlineMs: -1, ...options.demo });
    this.desk = desk;
    this.backend = backend;
    this.size = { columns: options.columns ?? 120, rows: options.rows ?? 36 };
    options.prepare?.(backend);
    const capabilities = { color: true, unicode: true, motion: false, ...options.capabilities };
    this.view = render(<App desk={desk} capabilities={capabilities} now={() => Stage.NOW} armMs={options.armMs ?? 0} pollMs={150} start={options.start} />);
    Object.defineProperty(this.view.stdout, 'columns', { get: () => this.size.columns });
    Object.defineProperty(this.view.stdout, 'rows', { get: () => this.size.rows });
    this.view.stdout.emit('resize');
  }

  static async open(options: StageOptions = {}): Promise<Stage> {
    const stage = new Stage(options);
    await stage.wait(120);
    return stage;
  }

  resize(columns: number, rows: number): void {
    Object.assign(this.size, { columns, rows });
    this.view.stdout.emit('resize');
  }

  confirms(): number {
    return this.backend.calls.filter((call) => call.path === '/signing/submit').length;
  }

  wait(ms = 60): Promise<void> {
    return new Promise((wake) => setTimeout(wake, ms));
  }

  frame(): string {
    return stripVTControlCharacters(this.view.lastFrame() ?? '');
  }

  async press(...keys: string[]): Promise<void> {
    for (const key of keys) {
      this.view.stdin.write(key);
      await this.wait(key === Stage.KEYS.escape ? 140 : 60);
    }
  }

  async type(text: string): Promise<void> {
    await this.press(...text);
  }

  async toSigning(target: string[], amount: string, extra: string[] = []): Promise<void> {
    const { enter } = Stage.KEYS;
    await this.press(...target, enter);
    await this.type(amount);
    await this.press(enter, ...extra);
    await this.wait(150);
    await this.press(enter);
  }

  close(): void {
    this.view.unmount();
  }
}
