import { writeFile } from 'node:fs/promises';

import type { Environment } from './environment.ts';

export type Fetch = typeof fetch;
export type Query = Record<string, string | number | boolean | null | undefined>;

export interface RequestOptions {
  query?: Query;
  body?: unknown;
  idempotencyKey?: string;
  account?: string;
  retry?: boolean;
}

export interface FieldError {
  field: string;
  code?: string;
  message?: string;
}

export class HevnApiError extends Error {
  static readonly RETRYABLE = new Set(['rate_limited', 'provider_unavailable', 'not_ready']);

  override name = 'HevnApiError';
  readonly status: number;
  readonly code: string;
  readonly details: Record<string, unknown>;
  readonly requestId: string | null;

  constructor(status: number, body: unknown, requestId: string | null = null, retryAfter = 0) {
    const error = (body as { error?: { code?: string; message?: string; details?: Record<string, unknown> } } | null)?.error ?? {};
    const code = error.code ?? HevnApiError.fallbackCode(status);
    super(`${status} ${code}: ${error.message ?? ''}`.trim());
    this.status = status;
    this.code = code;
    this.details = retryAfter > 0 ? { retryAfter, ...error.details } : (error.details ?? {});
    this.requestId = requestId ?? (typeof this.details.requestId === 'string' ? this.details.requestId : null);
  }

  static fallbackCode(status: number): string {
    if (status === 429) return 'rate_limited';
    if (status === 502 || status === 503 || status === 504) return 'provider_unavailable';
    if (status === 404) return 'not_found';
    return 'internal_error';
  }

  get retryable(): boolean {
    return HevnApiError.RETRYABLE.has(this.code) || this.details.retryable === true;
  }

  get fields(): FieldError[] {
    const fields = this.details.fields;
    if (!Array.isArray(fields)) return [];
    return fields.map((field) => (typeof field === 'string' ? { field } : (field as FieldError)));
  }
}

export interface HttpOptions {
  authorization: () => string;
  fetch?: Fetch;
  maxRetries?: number;
  sleep?: (ms: number) => Promise<void>;
}

export class Http {
  static readonly MAX_RETRIES = 5;
  static readonly BACKOFF_MS = 1_000;
  static readonly BACKOFF_CAP_MS = 8_000;
  static readonly MAX_WAIT_MS = 60_000;
  static readonly TRANSIENT_STATUS = new Set([425, 502, 503, 504]);

  readonly environment: Environment;
  readonly fetch: Fetch;
  readonly maxRetries: number;
  readonly #authorization: () => string;
  readonly #sleep: (ms: number) => Promise<void>;

  constructor(environment: Environment, options: HttpOptions) {
    this.environment = environment;
    this.fetch = options.fetch ?? fetch;
    this.maxRetries = options.maxRetries ?? Http.MAX_RETRIES;
    this.#authorization = options.authorization;
    this.#sleep = options.sleep ?? sleep;
  }

  url(path: string, query?: Query): URL {
    const url = new URL(this.environment.apiUrl + (path.startsWith('/') ? path : `/${path}`));
    for (const [name, value] of Object.entries(query ?? {})) {
      if (value !== undefined && value !== null) url.searchParams.set(name, String(value));
    }
    return url;
  }

  headers(options: RequestOptions): Record<string, string> {
    const headers: Record<string, string> = { accept: 'application/json', authorization: this.#authorization() };
    if (options.body !== undefined) headers['content-type'] = 'application/json';
    if (options.idempotencyKey) headers['idempotency-key'] = options.idempotencyKey;
    if (options.account) headers['x-hevn-account'] = options.account;
    return headers;
  }

  repeatable(method: string, options: RequestOptions): boolean {
    return options.retry ?? (method === 'GET' || method === 'HEAD' || options.idempotencyKey !== undefined);
  }

  async send(method: string, path: string, options: RequestOptions = {}): Promise<Response> {
    const repeatable = this.repeatable(method, options);
    let delay = Http.BACKOFF_MS;
    for (let attempt = 0; ; attempt += 1) {
      const response = await this.fetch(this.url(path, options.query), {
        method,
        headers: this.headers(options),
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      });
      if (attempt >= this.maxRetries || Http.retryAfter(response) > Http.MAX_WAIT_MS) return response;
      if (response.status === 429) {
        await this.#sleep(Http.retryAfter(response));
      } else if (repeatable && Http.TRANSIENT_STATUS.has(response.status)) {
        await this.#sleep(Math.max(Http.retryAfter(response, 0), delay));
        delay = Math.min(delay * 2, Http.BACKOFF_CAP_MS);
      } else {
        return response;
      }
    }
  }

  async json<T>(response: Response): Promise<T> {
    const text = await response.text();
    let body: unknown = {};
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        body = { error: { code: HevnApiError.fallbackCode(response.status), message: text.slice(0, 200) } };
      }
    }
    if (!response.ok) {
      throw new HevnApiError(response.status, body, response.headers.get('x-request-id'), Http.retryAfter(response, 0) / 1000);
    }
    return body as T;
  }

  static retryAfter(response: Response, fallback = 1000): number {
    const seconds = Number(response.headers.get('retry-after'));
    return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : fallback;
  }
}

export interface PollOptions {
  deadlineMs?: number;
  firstMs?: number;
  capMs?: number;
}

export class PollTimeout extends Error {
  override name = 'PollTimeout';
}

export async function pollUntil<T>(read: () => Promise<T>, done: (value: T) => boolean, options: PollOptions = {}): Promise<T> {
  const { deadlineMs = 120_000, firstMs = 1_000, capMs = 8_000 } = options;
  const until = Date.now() + deadlineMs;
  let delay = firstMs;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > until) throw new PollTimeout(`Polling did not finish within ${deadlineMs}ms`);
    await sleep(delay + Math.random() * (delay / 2));
    delay = Math.min(delay * 2, capMs);
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((wake) => setTimeout(wake, ms));
}

export async function saveTo(response: Response, into: string): Promise<string> {
  await writeFile(into, Buffer.from(await response.arrayBuffer()));
  return into;
}
