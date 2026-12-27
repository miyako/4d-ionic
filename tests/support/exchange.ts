import { CustomTransport, FetchTransport, type HttpRequest, type HttpResponse, type HttpTransport } from '@miyako/four-d';

export interface Exchange {
  request: { method: string; path: string; contentType?: string; body?: unknown };
  response: { status: number; contentType?: string; body: unknown };
}

const isBytes = (v: unknown): v is Uint8Array => v instanceof Uint8Array;
/** Bodies are stored as JSON where possible, so that a changed fixture is readable in a diff. */
const store = (body: unknown): unknown => {
  if (isBytes(body)) return { base64: Buffer.from(body).toString('base64') };
  if (typeof body !== 'string') return body;
  try { return { json: JSON.parse(body) as unknown }; } catch { return { text: body }; }
};
const load = (body: any): unknown => (body?.base64 !== undefined ? new Uint8Array(Buffer.from(body.base64, 'base64')) : body?.json !== undefined ? JSON.stringify(body.json) : body?.text ?? '');

export const describeRequest = (r: HttpRequest): Exchange['request'] => {
  const url = new URL(r.url);
  return JSON.parse(JSON.stringify({ method: r.method, path: url.pathname + url.search, contentType: r.headers['Content-Type'], body: r.body === undefined ? undefined : store(r.body) })) as Exchange['request'];
};

/** Records what the SDK sends and what the server answers. Cookies are never part of a fixture. */
export function recorder(): { transport: HttpTransport; take(): Exchange[] } {
  const real = new FetchTransport({ cookieMode: 'manual' });
  let log: Exchange[] = [];
  return {
    take: () => { const taken = log; log = []; return taken; },
    transport: new CustomTransport(async (request) => {
      const response = await real.send(request);
      log.push({ request: describeRequest(request), response: { status: response.status, contentType: response.headers['content-type'], body: store(response.data) } });
      return response;
    }),
  };
}

/** Plays a recording back and fails when the SDK sends anything else. */
export function replayer(exchanges: Exchange[]): { transport: HttpTransport; left(): number } {
  const queue = [...exchanges];
  return {
    left: () => queue.length,
    transport: new CustomTransport(async (request): Promise<HttpResponse> => {
      const next = queue.shift();
      const sent = describeRequest(request);
      if (!next || JSON.stringify(next.request) !== JSON.stringify(sent)) {
        throw Object.assign(new Error(`Unexpected request\n sent:     ${JSON.stringify(sent)}\n recorded: ${JSON.stringify(next?.request)}`), { name: 'FixtureMismatch' });
      }
      return { status: next.response.status, headers: next.response.contentType ? { 'content-type': next.response.contentType } : {}, data: load(next.response.body), setCookies: [] };
    }),
  };
}
