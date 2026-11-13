export interface Capabilities {
  color: boolean;
  unicode: boolean;
  motion: boolean;
}

export class Terminal {
  static detect(env: NodeJS.ProcessEnv = process.env, args: string[] = process.argv.slice(2)): Capabilities {
    const locale = `${env.LC_ALL ?? ''}${env.LC_CTYPE ?? ''}${env.LANG ?? ''}`;
    const unicode = env.HEVN_ASCII ? false : env.TERM !== 'linux' && env.TERM !== 'dumb' && (process.platform === 'win32' || /utf-?8/i.test(locale));
    return {
      color: !env.NO_COLOR && env.TERM !== 'dumb',
      unicode,
      motion: !env.HEVN_NO_MOTION && !args.includes('--no-motion'),
    };
  }

  static clipboard(text: string): string {
    return `\u001B]52;c;${Buffer.from(text, 'utf8').toString('base64')}\u0007`;
  }
}
