import type { EnvironmentName } from './environment.ts';

export interface HevnConnectOptions {
  environment?: EnvironmentName;
  appUrl?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

/** Options for one run of the HEVN window. */
export interface HevnConnectRunOptions {
  /**
   * The email the person typed in your own UI. The HEVN window then skips its sign-in choice, sends a one-time code
   * to this address and asks only for that code. The address can't be changed in the window.
   */
  email?: string;
}

export interface SessionLike {
  url: string;
  expiresAt?: string;
}

export type SessionInput = string | SessionLike;

export interface LinkResult {
  code: string;
}

export interface SignResult {
  status: string;
  payoutId: string;
  quoteId: string;
  reference: string | null;
}

export interface VerifyResult {
  status: string;
}

export class HevnConnectError extends Error {
  override name = 'HevnConnectError';
  readonly code: string;

  constructor(code: string, message = code) {
    super(message);
    this.code = code;
  }
}

export class HevnConnect {
  static readonly CHANNEL = 'hevn-connect';
  static readonly EMAIL_PARAM = 'login_hint';
  static readonly WINDOW = 'hevn-connect';
  static readonly WIDTH = 460;
  static readonly HEIGHT = 720;
  static readonly TIMEOUT_MS = 10 * 60_000;
  static readonly APP_URLS: Readonly<Record<EnvironmentName, string>> = {
    sandbox: 'https://sandbox.gethevn.com',
    production: 'https://app.gethevn.com',
  };

  static open(options: HevnConnectOptions = {}): HevnConnectWindow {
    const popup = window.open('about:blank', HevnConnect.WINDOW, HevnConnect.features());
    if (!popup) throw new HevnConnectError('popup_blocked', 'The browser blocked the HEVN window. Call open() inside a click handler.');
    return new HevnConnectWindow(popup, options);
  }

  /** Popup features that center the window over the page that opens it, kept on screen. */
  static features(): string {
    const width = Math.min(HevnConnect.WIDTH, window.screen.availWidth);
    const height = Math.min(HevnConnect.HEIGHT, window.screen.availHeight);
    const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - width) / 2));
    const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - height) / 2));
    return `popup,width=${width},height=${height},left=${left},top=${top}`;
  }

  static complete(location: Location = window.location): boolean {
    const params = new URLSearchParams(location.search);
    const state = params.get('state');
    if (!state) return false;
    const channel = new BroadcastChannel(HevnConnect.CHANNEL);
    channel.postMessage({ state, result: Object.fromEntries(params) });
    channel.close();
    window.close();
    return true;
  }
}

export class HevnConnectWindow {
  private readonly popup: Window;
  private readonly options: HevnConnectOptions;
  private readonly appOrigin: string | null;

  constructor(popup: Window, options: HevnConnectOptions) {
    this.popup = popup;
    this.options = options;
    const appUrl = options.appUrl ?? (options.environment ? HevnConnect.APP_URLS[options.environment] : null);
    this.appOrigin = appUrl ? new URL(appUrl).origin : null;
  }

  async link(session: SessionInput, options: HevnConnectRunOptions = {}): Promise<LinkResult> {
    const result = await this.run(session, options);
    return { code: HevnConnectWindow.required(result, 'code') };
  }

  async sign(session: SessionInput): Promise<SignResult> {
    const result = await this.run(session);
    const payoutId = HevnConnectWindow.required(result, 'payout');
    return {
      status: HevnConnectWindow.required(result, 'status'),
      payoutId,
      quoteId: payoutId.replace(/^po_/, ''),
      reference: result.reference ?? null,
    };
  }

  async verify(session: SessionInput, options: HevnConnectRunOptions = {}): Promise<VerifyResult> {
    const result = await this.run(session, options);
    return { status: HevnConnectWindow.required(result, 'status') };
  }

  close(): void {
    this.popup.close();
  }

  timeout(session: SessionInput): number {
    const limit = this.options.timeoutMs ?? HevnConnect.TIMEOUT_MS;
    const expiresAt = typeof session === 'string' || !session.expiresAt ? NaN : Date.parse(session.expiresAt);
    return Number.isFinite(expiresAt) ? Math.max(0, Math.min(limit, expiresAt - Date.now())) : limit;
  }

  run(session: SessionInput, options: HevnConnectRunOptions = {}): Promise<Record<string, string>> {
    let url: URL;
    let state: string;
    try {
      url = new URL(typeof session === 'string' ? session : session.url);
      state = HevnConnectWindow.nonce(url);
    } catch {
      return Promise.reject(new HevnConnectError('invalid_session', 'The session URL is not a HEVN sign-in session.'));
    }
    if (this.appOrigin && url.origin !== this.appOrigin) {
      return Promise.reject(new HevnConnectError('invalid_session', `The session URL does not point at ${this.appOrigin}.`));
    }
    const email = options.email?.trim();
    if (email) url.searchParams.set(HevnConnect.EMAIL_PARAM, email);
    const channel = new BroadcastChannel(HevnConnect.CHANNEL);
    return new Promise<Record<string, string>>((resolve, reject) => {
      const settle = (done: () => void) => {
        window.clearTimeout(timer);
        this.options.signal?.removeEventListener('abort', aborted);
        channel.close();
        done();
      };
      const aborted = () => settle(() => reject(new HevnConnectError('aborted')));
      const timer = window.setTimeout(() => settle(() => reject(new HevnConnectError('timeout'))), this.timeout(session));
      this.options.signal?.addEventListener('abort', aborted, { once: true });
      channel.onmessage = (event: MessageEvent<{ state?: string; result?: Record<string, string> }>) => {
        if (event.data?.state !== state || !event.data.result) return;
        const result = event.data.result;
        settle(() => (result.error ? reject(new HevnConnectError(result.error)) : resolve(result)));
      };
      this.popup.location.href = url.toString();
    });
  }

  private static required(result: Record<string, string>, key: string): string {
    const value = result[key];
    if (!value) throw new HevnConnectError('invalid_response', `The HEVN window answered without ${key}.`);
    return value;
  }

  private static nonce(url: URL): string {
    const token = url.searchParams.get('session') ?? '';
    const body = token.split('.')[1] ?? '';
    const json = atob(
      body
        .replace(/-/g, '+')
        .replace(/_/g, '/')
        .padEnd(Math.ceil(body.length / 4) * 4, '='),
    );
    const nonce = (JSON.parse(json) as { nonce?: unknown }).nonce;
    if (typeof nonce !== 'string' || !nonce) throw new Error('missing nonce');
    return nonce;
  }
}
