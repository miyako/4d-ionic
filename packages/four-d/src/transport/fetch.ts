import type { HttpRequest, HttpResponse, HttpTransport } from './types';

export interface FetchTransportOptions {
  fetch?: typeof globalThis.fetch;
  /** Defaults to `platform` where a browser document or worker owns cookies, otherwise `manual`. */
  cookieMode?: 'manual' | 'platform';
}

const inBrowser = (): boolean => typeof (globalThis as { document?: unknown }).document !== 'undefined'
  || typeof (globalThis as { WorkerGlobalScope?: unknown }).WorkerGlobalScope !== 'undefined';

/** Fetch-based transport for browsers, PWAs and Node. */
export class FetchTransport implements HttpTransport {
  readonly cookieMode: 'manual' | 'platform';
  private readonly fetchImpl: typeof globalThis.fetch;

  constructor(options: FetchTransportOptions = {}) {
    this.fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.cookieMode = options.cookieMode ?? (inBrowser() ? 'platform' : 'manual');
  }

  async send<T>(request: HttpRequest): Promise<HttpResponse<T>> {
    const manual = this.cookieMode === 'manual';
    const response = await this.fetchImpl(request.url, {
      method: request.method,
      headers: request.headers,
      body: request.body as BodyInit | undefined,
      signal: request.signal,
      credentials: manual ? 'omit' : 'include',
      // In manual mode the SDK follows redirects itself so no Set-Cookie is lost on the way.
      redirect: manual ? 'manual' : 'follow',
    });
    const headers: Record<string, string> = {};
    response.headers.forEach((value, name) => { headers[name.toLowerCase()] = value; });
    const data = request.responseType === 'binary'
      ? new Uint8Array(await response.arrayBuffer())
      : request.responseType === 'json' ? await response.json() : await response.text();
    return { status: response.status, headers, data: data as T, setCookies: response.headers.getSetCookie?.() ?? [] };
  }
}
