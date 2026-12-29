import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { promisify } from 'node:util';

import { ENVIRONMENTS, Hevn, HevnApiError, pollUntil, SigningKey, type Environment, type HevnAccount } from '../../src/index.ts';

const run = promisify(execFile);

export interface Sandbox {
  apiKey: string;
  keyPath: string;
}

export class Settings {
  static readonly DOTENV = existsSync('.env') ? readFileSync('.env', 'utf8') : '';

  static get(name: string): string | undefined {
    const value = process.env[name] ?? Settings.DOTENV.match(new RegExp(`^${name}=(.*)$`, 'm'))?.[1];
    return value?.trim() || undefined;
  }

  static sandbox(): Sandbox | string {
    const apiKey = Settings.get('HEVN_API_KEY');
    const source = process.env.HEVN_SIGNING_KEY_PEM ?? Settings.DOTENV;
    const inline = source.match(/-----BEGIN [A-Z ]+-----[\s\S]+?-----END [A-Z ]+-----/)?.[0];
    const path = Settings.get('HEVN_SIGNING_KEY_PEM');
    if (!apiKey || (!inline && !(path && existsSync(path)))) return 'HEVN_API_KEY and HEVN_SIGNING_KEY_PEM are required for the sandbox e2e';
    if (!inline) return { apiKey, keyPath: path! };
    const keyPath = join(mkdtempSync(join(tmpdir(), 'dapi-e2e-')), 'key.pem');
    writeFileSync(keyPath, inline, { mode: 0o600 });
    return { apiKey, keyPath };
  }

  static environment(): Environment {
    return {
      ...ENVIRONMENTS.sandbox,
      apiUrl: Settings.get('HEVN_API_URL') ?? ENVIRONMENTS.sandbox.apiUrl,
      privyAppId: Settings.get('HEVN_PRIVY_APP_ID') ?? ENVIRONMENTS.sandbox.privyAppId,
    };
  }
}

export function session(env: Sandbox): Hevn {
  return new Hevn({ apiKey: env.apiKey, signingKey: SigningKey.fromFile(env.keyPath), environment: Settings.environment() });
}

async function spawnExample(env: Sandbox, name: string, args: string[]): Promise<{ code: number; output: string }> {
  try {
    const { stdout } = await run(process.execPath, [`examples/${name}.ts`, ...args], {
      env: { ...process.env, HEVN_API_KEY: env.apiKey, HEVN_SIGNING_KEY_PEM: env.keyPath, HEVN_ENV: 'sandbox' },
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

export async function example(env: Sandbox, name: string, args: string[] = []): Promise<string> {
  const { code, output } = await spawnExample(env, name, args);
  if (code !== 0) assert.fail(`examples/${name}.ts failed\n${output}`);
  return output;
}

export async function exampleRefusal(env: Sandbox, name: string, args: string[], exitCodes: number[]): Promise<string> {
  const { code, output } = await spawnExample(env, name, args);
  assert.ok(exitCodes.includes(code), `examples/${name}.ts exited ${code}, expected one of ${exitCodes}\n${output}`);
  return output;
}

export function field(output: string, pattern: RegExp): string {
  const value = output.match(pattern)?.[1];
  assert.ok(value, `no ${pattern} in example output:\n${output}`);
  return value;
}

export function micro(amount: string | number | null | undefined): number {
  return Math.round(Number(amount ?? 0) * 1e6);
}

export async function held(account: HevnAccount, token: 'USDC' | 'EURC'): Promise<number> {
  const { accounts } = await account.balance();
  return micro(accounts.find((row) => row.account === `base_smart_wallet/${token}`)?.balance);
}

export function usdc(account: HevnAccount): Promise<number> {
  return held(account, 'USDC');
}

export async function fundOwnWallet(hevn: Hevn, atLeast: number, token: 'USDC' | 'EURC' = 'USDC'): Promise<void> {
  if ((await held(hevn.own, token)) >= atLeast * 1e6) return;
  try {
    await hevn.own.sandbox.faucet({ amount: '1.00', token }, { idempotencyKey: `e2e-own-${token}-${Date.now()}` });
  } catch (error) {
    if (!(error instanceof HevnApiError) || !error.message.includes('faucet')) throw error;
  }
  await pollUntil(
    () => held(hevn.own, token),
    (seen) => seen >= atLeast * 1e6,
    { firstMs: 2_000, deadlineMs: 120_000 },
  ).catch(() => undefined);
}

export function need<Value>(t: TestContext, value: Value | null | undefined, why: string): value is Value {
  if (value !== null && value !== undefined) return true;
  t.skip(why);
  return false;
}

export function refusal(status: number, code?: string): (error: unknown) => boolean {
  return (error) => {
    assert.ok(error instanceof HevnApiError, `expected ${status} ${code ?? ''}, got ${String(error)}`);
    assert.equal(error.status, status, error.message);
    if (code) assert.equal(error.code, code, error.message);
    return true;
  };
}
