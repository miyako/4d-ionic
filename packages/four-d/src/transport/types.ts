export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface HttpRequest {
  method: HttpMethod;
  url: string;
  headers: Record<string, string>;
  body?: string | Uint8Array | ArrayBuffer;
  /** `text` leaves JSON decoding to the SDK, which tolerates malformed 4D bodies. */
  responseType?: 'json' | 'text' | 'binary';
  signal?: AbortSignal;
  timeoutMs?: number;
  connectTimeoutMs?: number;
  onProgress?: (progress: TransferProgress) => void;
}

export interface TransferProgress { loaded: number; total?: number }

export interface HttpResponse<T = unknown> {
  status: number;
  headers: Record<string, string>;
  data: T;
  /** Individual Set-Cookie values; they cannot be joined into one header safely. */
  setCookies?: string[];
}

export interface HttpTransport {
  /**
   * `manual`: the SDK sends `Cookie` and stores `Set-Cookie` itself, isolated per context.
   * `platform`: the browser owns the cookies and script cannot see them.
   */
  readonly cookieMode?: 'manual' | 'platform';
  send<T = unknown>(request: HttpRequest): Promise<HttpResponse<T>>;
  clearCookies?(url: string): Promise<void>;
}

/** Wraps a function as a transport, for enterprise stacks and tests. */
export class CustomTransport implements HttpTransport {
  constructor(
    private readonly handler: (request: HttpRequest) => Promise<HttpResponse>,
    readonly cookieMode: 'manual' | 'platform' = 'manual',
  ) {}
  send<T>(request: HttpRequest): Promise<HttpResponse<T>> {
    return this.handler(request) as Promise<HttpResponse<T>>;
  }
}
