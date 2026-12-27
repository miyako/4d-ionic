import {
  FourDAuthError, FourDCancelledError, FourDError, FourDNetworkError, FourDProtocolError, errorFromResponse,
} from '../errors';
import type { Logger } from '../ports';
import { isObject, parseBody } from '../protocol';
import type { CookieStore } from '../transport/cookies';
import type { HttpMethod, HttpResponse, HttpTransport, TransferProgress } from '../transport/types';
import type { UriBuilder } from '../uri';

export interface RestRequest {
  method?: HttpMethod;
  /** Bytes are sent as is; anything else as JSON. */
  body?: unknown;
  headers?: Record<string, string>;
  responseType?: 'json' | 'binary';
  signal?: AbortSignal;
  timeoutMs?: number;
  onProgress?: (progress: TransferProgress) => void;
  /** Set to false for login exchanges, which must not trigger a re-login. */
  authenticated?: boolean;
}

export interface RestResponse<T = unknown> { status: number; headers: Record<string, string>; body: T }

export interface RestClientOptions {
  uri: UriBuilder;
  transport: HttpTransport;
  cookies: CookieStore;
  headers?: () => Record<string, string>;
  logger?: Logger;
  timeout?: { connectMs?: number; requestMs?: number };
}

const MAX_REDIRECTS = 5;

/** URL with every value removed: keys, filters and parameters may be personal data. */
export function redactUrl(url: string): string {
  const u = new URL(url);
  const path = decodeURIComponent(u.pathname).replace(/\([^/]*\)/g, '(…)').replace(/\[[^/]*\]/g, '[…]').replace(/(\$entityset\/)[0-9A-F]+/i, '$1…');
  const names = [...u.searchParams.keys()];
  return path + (names.length ? `?${names.join('&')}` : '');
}

/**
 * Raw protocol access: every request of the SDK goes through here, so cookies, session renewal,
 * redirects and error mapping apply to hand-written calls too.
 */
export class RestClient {
  readonly uri: UriBuilder;
  /** Called at most once per expired session. Resolves once a new session is ready, rejects otherwise. */
  onSessionExpired?: () => Promise<void>;
  private generation = 0;
  private renewal?: Promise<void>;
  private cookieQueue: Promise<void> = Promise.resolve();
  private disposed = false;

  constructor(private readonly options: RestClientOptions) { this.uri = options.uri; }

  /** Starts a new session generation: cookies of requests still in flight are ignored from now on. */
  invalidateSession(): void { this.generation++; }

  async clearCookies(): Promise<void> {
    this.invalidateSession();
    await this.enqueue(() => this.options.cookies.clear(this.uri.root));
    await this.options.transport.clearCookies?.(this.uri.root);
  }

  async hasCookies(): Promise<boolean> {
    await this.cookieQueue;
    return (await this.options.cookies.getCookies(this.uri.root)).length > 0;
  }

  dispose(): void { this.disposed = true; this.invalidateSession(); }

  /** Sends a request and returns its decoded body; failures are thrown as `FourDError`. */
  async json<T = unknown>(url: string, request: RestRequest = {}): Promise<T> {
    return (await this.request<T>(url, request)).body;
  }

  async request<T = unknown>(url: string, request: RestRequest = {}): Promise<RestResponse<T>> {
    if (this.disposed) throw new FourDCancelledError('The client is disposed', { reason: 'disposed' });
    if (request.authenticated === false) return this.exchange<T>(url, request);
    if (this.renewal) await this.renewal;
    const generation = this.generation;
    try {
      return await this.exchange<T>(url, request);
    } catch (error) {
      // 1651 means 4D rejected the request before running it, so replaying is safe even for writes.
      if (!(error instanceof FourDAuthError) || error.reason !== 'notLoggedIn' || !this.onSessionExpired) throw error;
      if (generation === this.generation) await this.renew(error);
      else if (this.renewal) await this.renewal;
      return this.exchange<T>(url, request);
    }
  }

  private renew(cause: FourDAuthError): Promise<void> {
    this.renewal ??= (async () => {
      // Late answers of the expired session must not overwrite the cookie of the new one.
      this.invalidateSession();
      try {
        await this.onSessionExpired?.();
      } catch (error) {
        throw error instanceof FourDError ? error : new FourDAuthError(cause.message, { reason: 'expired', cause: error });
      } finally { this.renewal = undefined; }
    })();
    return this.renewal;
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    const next = this.cookieQueue.then(task);
    this.cookieQueue = next.catch(() => undefined);
    return next;
  }

  private async exchange<T>(url: string, request: RestRequest): Promise<RestResponse<T>> {
    const started = Date.now();
    const method = request.method ?? (request.body === undefined ? 'GET' : 'POST');
    let status: number | undefined;
    let failure: unknown;
    try {
      const response = await this.deliver(url, method, request);
      status = response.status;
      return this.decode<T>(response, request);
    } catch (error) {
      failure = error;
      throw error;
    } finally {
      this.options.logger?.log({
        method, path: redactUrl(url), status, durationMs: Date.now() - started,
        error: failure instanceof FourDError ? failure.kind : failure ? 'unknown' : undefined,
      });
    }
  }

  private async deliver(startUrl: string, startMethod: HttpMethod, request: RestRequest): Promise<HttpResponse> {
    const { transport, cookies } = this.options;
    const manual = transport.cookieMode !== 'platform';
    const generation = this.generation;
    const bytes = request.body instanceof Uint8Array || request.body instanceof ArrayBuffer;
    let body = request.body === undefined ? undefined : bytes ? (request.body as Uint8Array) : JSON.stringify(request.body);
    let url = startUrl;
    let method = startMethod;

    for (let hop = 0; ; hop++) {
      if (new URL(url).origin !== this.uri.origin) {
        throw new FourDProtocolError('Refusing to send a session to another origin', { reason: 'foreignOrigin' });
      }
      const headers: Record<string, string> = { Accept: 'application/json, */*;q=0.5', ...this.options.headers?.(), ...request.headers };
      if (body !== undefined && !Object.keys(headers).some((h) => h.toLowerCase() === 'content-type')) {
        headers['Content-Type'] = bytes ? 'application/octet-stream' : 'application/json';
      }
      if (manual) {
        await this.cookieQueue;
        const jar = await cookies.getCookies(url);
        if (jar.length) headers['Cookie'] = jar.join('; ');
      }
      const response = await this.transmit({
        method, url, headers, body, onProgress: request.onProgress,
        responseType: request.responseType === 'binary' ? 'binary' : 'text',
      }, request);
      if (manual && response.setCookies?.length && generation === this.generation) {
        const received = response.setCookies;
        await this.enqueue(async () => {
          if (generation === this.generation) await cookies.setCookies(url, received);
        });
      }
      const location = response.headers['location'];
      if (![301, 302, 303, 307, 308].includes(response.status) || !location) return response;
      if (hop >= MAX_REDIRECTS) throw new FourDProtocolError('Too many redirects', { httpStatus: response.status });
      const target = new URL(location, url);
      if (target.origin !== this.uri.origin) {
        throw new FourDProtocolError('The server redirected to another origin', { httpStatus: response.status, reason: 'foreignOrigin' });
      }
      if (response.status === 303 || (response.status < 303 && method === 'POST')) { method = 'GET'; body = undefined; }
      url = target.toString();
    }
  }

  private async transmit(message: Parameters<HttpTransport['send']>[0], request: RestRequest): Promise<HttpResponse> {
    const timeoutMs = request.timeoutMs ?? this.options.timeout?.requestMs ?? 60_000;
    const controller = new AbortController();
    const { signal } = request;
    if (signal?.aborted) throw new FourDCancelledError('Request cancelled');
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    // Races the transport, because a native bridge may not honour the signal.
    const interrupted = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new FourDNetworkError(`No answer within ${timeoutMs} ms`, { reason: 'timeout', retryable: true, ambiguous: true }));
        controller.abort();
      }, timeoutMs);
      onAbort = () => {
        reject(new FourDCancelledError('Request cancelled', { ambiguous: message.method !== 'GET' }));
        controller.abort();
      };
      signal?.addEventListener('abort', onAbort, { once: true });
    });
    try {
      const sent = this.options.transport.send({
        ...message, signal: controller.signal, timeoutMs, connectTimeoutMs: this.options.timeout?.connectMs,
      });
      sent.catch(() => undefined);
      return await Promise.race([sent, interrupted]);
    } catch (error) {
      if (error instanceof FourDError) throw error;
      // Whether the bytes arrived is unknown here, so writes must be treated as ambiguous.
      throw new FourDNetworkError(error instanceof Error ? error.message : 'Network failure', { retryable: true, ambiguous: true, cause: error });
    } finally {
      clearTimeout(timer);
      if (onAbort) signal?.removeEventListener('abort', onAbort);
    }
  }

  private decode<T>(response: HttpResponse, request: RestRequest): RestResponse<T> {
    let body: unknown = response.data;
    if (request.responseType === 'binary') {
      const type = response.headers['content-type'] ?? '';
      const text = response.status >= 400 || type.includes('json') ? parseBody(new TextDecoder().decode(body as Uint8Array)) : undefined;
      const error = errorFromResponse(response.status, text);
      if (error) throw error;
      return { status: response.status, headers: response.headers, body: body as T };
    }
    if (typeof body === 'string') {
      const text = body;
      body = parseBody(text);
      if (body === undefined && text.trim() && response.status < 400) {
        throw new FourDProtocolError('The response is not JSON; check baseUrl and restPath', { httpStatus: response.status, response: text.slice(0, 500) });
      }
      if (body === undefined && text.trim()) body = text.slice(0, 500);
    }
    // Entity set reads and function results may be arrays or scalars; only objects carry envelopes.
    const error = errorFromResponse(response.status, isObject(body) ? body : undefined);
    if (error) throw error;
    return { status: response.status, headers: response.headers, body: body as T };
  }
}
