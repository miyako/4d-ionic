import type { HttpRequest, HttpResponse, HttpTransport } from '@miyako/four-d';
import { fromBase64, toBase64 } from './base64';

/** The part of `CapacitorHttp` that is used. */
export interface HttpPlugin {
  request(options: {
    url: string; method: string; headers: Record<string, string>; data?: unknown; dataType?: 'file';
    responseType: 'text' | 'arraybuffer'; connectTimeout?: number; readTimeout?: number; disableRedirects?: boolean;
  }): Promise<{ status: number; headers: Record<string, string>; data: unknown; url: string }>;
}
/** The part of `CapacitorCookies` that is used. */
export interface CookiesPlugin { clearCookies(options: { url: string }): Promise<void> }

export interface CapacitorHttpTransportOptions { http: HttpPlugin; cookies: CookiesPlugin; platform: string }

/**
 * Splits the single `set-cookie` string that both native layers build by joining with ", ". A comma
 * starts a new cookie only when `name=` follows, so `Expires=Wed, 21 Oct …` stays intact.
 */
export const splitSetCookie = (joined: string): string[] => joined.split(/,(?=\s*[^;,=\s]+=)/).map((c) => c.trim()).filter(Boolean);

/**
 * Lets requests that send the same cookie run together and keeps all others apart. The operating system
 * has one cookie jar per app; without this, two contexts on one server could pick up each other's session.
 */
class SessionLane {
  private key?: string;
  private running = 0;
  private waiting: { key: string | undefined; start: () => void }[] = [];

  /** @returns true when the caller opens a new lane and must clear the native jar. */
  async enter(key: string | undefined): Promise<boolean> {
    if (!(this.running === 0 && this.waiting.length === 0) && !(key !== undefined && key === this.key && this.waiting.length === 0)) {
      await new Promise<void>((start) => { this.waiting.push({ key, start }); });
    } else this.running++;
    const opened = this.key !== key || key === undefined;
    this.key = key;
    return opened;
  }

  leave(): void {
    if (--this.running > 0) return;
    this.key = undefined;
    const next = this.waiting.shift();
    if (!next) return;
    this.running++;
    next.start();
    // Requests without a cookie receive a new session, so each of them runs alone.
    while (next.key !== undefined && this.waiting[0]?.key === next.key) { this.running++; this.waiting.shift()!.start(); }
  }
}

const lanes = new Map<string, SessionLane>();

/**
 * Native HTTP through `CapacitorHttp`. The SDK's own cookie store is authoritative: the native jar is
 * emptied before and after use, so that sessions neither mix nor stay on disk unencrypted.
 *
 * Limits of the plugin: a request cannot be aborted natively (the SDK stops waiting for it), and progress
 * is reported at the start and the end only.
 */
export class CapacitorHttpTransport implements HttpTransport {
  readonly cookieMode = 'manual';
  constructor(private readonly options: CapacitorHttpTransportOptions) {}

  async clearCookies(url: string): Promise<void> { await this.options.cookies.clearCookies({ url }); }

  async send<T>(request: HttpRequest): Promise<HttpResponse<T>> {
    const { origin } = new URL(request.url);
    const lane = lanes.get(origin) ?? new SessionLane();
    lanes.set(origin, lane);
    const opened = await lane.enter(request.headers['Cookie']);
    try {
      if (opened) await this.clearCookies(request.url);
      return await this.exchange<T>(request);
    } finally {
      try { await this.clearCookies(request.url); } finally { lane.leave(); }
    }
  }

  private async exchange<T>(request: HttpRequest): Promise<HttpResponse<T>> {
    if (request.signal?.aborted) throw new Error('Aborted before the request was sent');
    const binary = request.body !== undefined && typeof request.body !== 'string';
    const bytes = binary ? (request.body instanceof ArrayBuffer ? new Uint8Array(request.body) : request.body as Uint8Array) : undefined;
    const size = bytes?.length;
    if (size !== undefined) request.onProgress?.({ loaded: 0, total: size });
    const response = await this.options.http.request({
      url: request.url, method: request.method, headers: request.headers,
      data: bytes ? toBase64(bytes) : request.body,
      dataType: bytes ? 'file' : undefined,
      responseType: request.responseType === 'binary' ? 'arraybuffer' : 'text',
      connectTimeout: request.connectTimeoutMs ?? request.timeoutMs, readTimeout: request.timeoutMs,
      // The SDK follows redirects itself, to the same origin only.
      disableRedirects: true,
    });
    if (size !== undefined) request.onProgress?.({ loaded: size, total: size });
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(response.headers ?? {})) headers[name.toLowerCase()] = String(value);
    const joined = headers['set-cookie'];
    const data = request.responseType === 'binary' ? this.bytes(response.data, response.status) : text(response.data);
    if (request.responseType === 'binary' && data instanceof Uint8Array) request.onProgress?.({ loaded: data.length, total: data.length });
    return { status: response.status, headers, data: data as T, setCookies: joined ? splitSetCookie(joined) : [] };
  }

  private bytes(data: unknown, status: number): Uint8Array {
    if (data === null || data === undefined || data === '') return new Uint8Array();
    // JSON bodies arrive parsed whatever type was asked for, and Android returns error bodies as plain text.
    if (typeof data !== 'string') return new TextEncoder().encode(JSON.stringify(data));
    return status >= 400 && this.options.platform === 'android' ? new TextEncoder().encode(data) : fromBase64(data);
  }
}

/** Both platforms parse JSON bodies natively; the core expects text. */
const text = (data: unknown): string => (data === null || data === undefined ? '' : typeof data === 'string' ? data : JSON.stringify(data));
