import { Hevn, HevnApiError, IntentRefused, SigningKey, type AccountHandle, type OwnAccount } from '../src/index.ts';

export class Example {
  static hevn(): Hevn {
    return new Hevn({ signingKey: SigningKey.fromEnvIfSet(), account: process.env.HEVN_ACCOUNT || undefined });
  }

  static account(hevn: Hevn, ref: string | undefined): OwnAccount | AccountHandle {
    if (!ref || ref === 'own') return hevn.own;
    return ref.startsWith('cl_') ? hevn.clients.client(ref) : hevn.account(ref);
  }

  static usage(text: string): never {
    console.error(`usage: ${text}`);
    process.exit(1);
  }

  static async run(main: () => Promise<void>): Promise<void> {
    try {
      await main();
    } catch (error) {
      if (error instanceof IntentRefused) {
        console.error('refused to sign:', error.code, error.message, error.details);
        process.exit(2);
      }
      if (error instanceof HevnApiError) {
        console.error('HEVN answered', error.status, error.code, error.message, error.details, error.requestId ?? '');
        process.exit(3);
      }
      throw error;
    }
  }
}
