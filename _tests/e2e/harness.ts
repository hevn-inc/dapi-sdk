// Shared by the sandbox e2e suites: credentials, running examples/*.ts as child processes, and balance checks through the SDK.
// Credentials come from the environment or ./.env: HEVN_EMAIL, and HEVN_KEY_PEM as a path or an inline PEM.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { promisify } from 'node:util';

import { DeveloperKey, Hevn, HevnApiError, pollUntil, type HevnAccount, type SandboxCredit } from '../../src/index.ts';

const run = promisify(execFile);
const dotenv = existsSync('.env') ? readFileSync('.env', 'utf8') : '';

export interface Sandbox {
  keyPath: string;
  email: string;
}

/** One setting of the run, from the environment or a `NAME=value` line of ./.env. */
export function setting(name: string): string | undefined {
  const value = process.env[name] ?? dotenv.match(new RegExp(`^${name}=(.*)$`, 'm'))?.[1];
  return value?.trim() || undefined;
}

/** The sandbox credentials, or a skip reason when they are missing. An inline PEM is written to a temp file so examples can use `DeveloperKey.fromEnv()`. */
export function sandbox(): Sandbox | string {
  const source = process.env.HEVN_KEY_PEM ?? dotenv;
  const inline = source.match(/-----BEGIN [A-Z ]+-----[\s\S]+?-----END [A-Z ]+-----/)?.[0];
  const path = setting('HEVN_KEY_PEM');
  const email = setting('HEVN_EMAIL');
  if (!email || (!inline && !(path && existsSync(path)))) return 'HEVN_KEY_PEM and HEVN_EMAIL are required for the sandbox e2e';
  if (!inline) return { keyPath: path!, email };
  const keyPath = join(mkdtempSync(join(tmpdir(), 'dapi-e2e-')), 'key.pem');
  writeFileSync(keyPath, inline, { mode: 0o600 });
  return { keyPath, email };
}

export function session(env: Sandbox): Hevn {
  return new Hevn({ key: DeveloperKey.fromFile(env.keyPath), email: env.email });
}

/** Runs `node examples/<name>.ts ...args` and returns its stdout; a non-zero exit fails with the example's output attached. */
export async function example(env: Sandbox, name: string, args: string[] = []): Promise<string> {
  const { code, output } = await spawnExample(env, name, args);
  if (code !== 0) assert.fail(`examples/${name}.ts failed\n${output}`);
  return output;
}

async function spawnExample(env: Sandbox, name: string, args: string[]): Promise<{ code: number; output: string }> {
  try {
    const { stdout } = await run(process.execPath, [`examples/${name}.ts`, ...args], {
      env: { ...process.env, HEVN_KEY_PEM: env.keyPath, HEVN_EMAIL: env.email, HEVN_ENV: 'sandbox' }, // HEVN_API_URL passes through
      timeout: 540_000,
    });
    process.stdout.write(stdout.replace(/^/gm, `  [${name}] `));
    return { code: 0, output: stdout };
  } catch (error) {
    const { code, stdout = '', stderr = '' } = error as { code?: number | string; stdout?: string; stderr?: string };
    process.stdout.write(`${stdout}${stderr}`.replace(/^/gm, `  [${name}] `));
    return { code: typeof code === 'number' ? code : -1, output: `${stdout}${stderr}` };
  }
}

/** Runs an example that is expected to refuse, and returns its output; any other exit code fails. */
export async function exampleRefusal(env: Sandbox, name: string, args: string[], exitCode: number): Promise<string> {
  const { code, output } = await spawnExample(env, name, args);
  assert.equal(code, exitCode, `examples/${name}.ts exited ${code}, expected ${exitCode}\n${output}`);
  return output;
}

/** The first capture group of `pattern` in an example's output. */
export function field(output: string, pattern: RegExp): string {
  const value = output.match(pattern)?.[1];
  assert.ok(value, `no ${pattern} in example output:\n${output}`);
  return value;
}

/** An amount in micro-units, so that sums and deltas compare exactly. */
export function micro(amount: string | number | null | undefined): number {
  return Math.round(Number(amount ?? 0) * 1e6);
}

/** Repeats one sandbox credit with its own `Idempotency-Key` while it answers `submitted`, slowly: each call counts against 60 money calls an hour. */
export function settled<Credit extends { status: SandboxCredit['status'] }>(credit: () => Promise<Credit>): Promise<Credit> {
  return pollUntil(credit, (seen) => seen.status !== 'submitted', { deadlineMs: 240_000, firstMs: 5_000, capMs: 20_000 });
}

/** Tops the integrator's own main wallet up from the faucet when it holds less than `atLeast` USDC (at most 1: the faucet refuses a fuller wallet). */
export async function fundOwnWallet(hevn: Hevn, atLeast: number): Promise<void> {
  if ((await usdc(hevn.own)) >= atLeast * 1e6) return;
  const idempotencyKey = `e2e-own-${Date.now()}`; // one key, so a repeated 202 resumes the same credit
  try {
    await settled(() => hevn.own.sandbox.deposit({ amount: '1.00', token: 'USDC' }, { idempotencyKey }));
  } catch (error) {
    // The faucet counts the sub accounts too: an account holding 1 USDC across them is not topped up.
    if (!(error instanceof HevnApiError) || error.code !== 'sandbox_faucet_balance_too_high') throw error;
  }
}

/** USDC on the account's main wallet, in micro-units. */
export async function usdc(account: HevnAccount): Promise<number> {
  const balance = await account.balance();
  return micro(balance.accounts.find((row) => row.account === 'USDC' && !row.accountId)?.balance);
}

/** Waits until the main wallet's USDC balance moves by `delta` (USDC) from `before`, then returns the actual move. */
export async function usdcChange(account: HevnAccount, before: number, delta: number): Promise<number> {
  const target = before + Math.round(delta * 1e6);
  const after = await pollUntil(
    () => usdc(account),
    (seen) => seen === target,
    { firstMs: 2_000, deadlineMs: 180_000 },
  ).catch(() => usdc(account));
  return (after - before) / 1e6;
}

/** Skips the running step with a reason unless `value` is there: the steps of one scenario build on each other. */
export function need<Value>(t: TestContext, value: Value | null | undefined, why: string): value is Value {
  if (value !== null && value !== undefined) return true;
  t.skip(why);
  return false;
}

/** An assert.rejects matcher for one API refusal. */
export function refusal(status: number, code: string): (error: unknown) => boolean {
  return (error) => {
    assert.ok(error instanceof HevnApiError, `expected ${status} ${code}, got ${String(error)}`);
    assert.deepEqual([error.status, error.code], [status, code], error.message);
    return true;
  };
}
