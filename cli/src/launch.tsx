import { existsSync } from 'node:fs';
import { render } from 'ink';
import { DeveloperKey, KeyFormatError } from '@hevn/dapi-sdk';

import { App } from './app.tsx';
import { Desk } from './desk.ts';
import { Terminal } from './terminal.ts';

export class Launch {
  static readonly ENVIRONMENTS = ['sandbox', 'production'];
  static readonly OVERRIDES: Record<string, string> = { HEVN_API_URL: 'API', HEVN_PRIVY_APP_ID: 'signing app' };

  static readonly USAGE = [
    'hevn: your HEVN account in the terminal',
    '',
    'Usage: hevn [--env-file <path>] [--no-motion]',
    '',
    'Environment (from the process, or from the file named by --env-file):',
    '  HEVN_KEY_PEM   developer key: the PEM itself or a path to its file',
    '  HEVN_EMAIL     email of the account the key belongs to',
    '  HEVN_ENV       sandbox (default) or production',
    '  HEVN_API_URL   optional, another deployment of the API',
    '  NO_COLOR, HEVN_NO_MOTION, HEVN_ASCII   plain output switches',
  ].join('\n');

  static settings(env: NodeJS.ProcessEnv): { environment: 'sandbox' | 'production'; email: string; overrides: string[] } {
    const named = env.HEVN_ENV || 'sandbox';
    if (named !== 'sandbox' && named !== 'production') throw new Error(`HEVN_ENV must be sandbox or production, not "${named}"`);
    if (!env.HEVN_EMAIL) throw new Error('HEVN_EMAIL is not set. Run hevn --help for the variables it reads.');
    const overrides = Object.keys(Launch.OVERRIDES)
      .filter((name) => env[name])
      .map((name) => Launch.OVERRIDES[name]);
    return { environment: named, email: env.HEVN_EMAIL, overrides };
  }

  static envFile(args: string[]): string | null {
    const flag = args.indexOf('--env-file');
    if (flag < 0) return null;
    const path = args[flag + 1];
    if (!path || !existsSync(path)) throw new Error(`The env file ${path ?? ''} does not exist`);
    return path;
  }

  static key(): DeveloperKey {
    try {
      return DeveloperKey.fromEnv();
    } catch (error) {
      throw new Error(error instanceof KeyFormatError ? error.message : 'HEVN_KEY_PEM does not point to a readable key file');
    }
  }

  static async run(args: string[]): Promise<void> {
    if (args.includes('--help') || args.includes('-h')) {
      console.log(Launch.USAGE);
      return;
    }
    try {
      const file = Launch.envFile(args);
      if (file) process.loadEnvFile(file);
      const { email, overrides } = Launch.settings(process.env);
      if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('hevn is an interactive app and needs a terminal.');
      const desk = new Desk({ key: Launch.key(), email, overrides });
      const app = render(<App desk={desk} capabilities={Terminal.detect(process.env, args)} />, { alternateScreen: true });
      await app.waitUntilExit();
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    }
  }
}
