import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CustomTransport, type HttpRequest, type HttpResponse } from '@miyako/four-d';

type Row = Record<string, unknown> & { __STAMP: number; __TS: number };
export type Fault = 'before' | 'after' | undefined;

/** Catalog recorded from 4D Server 21.2. */
export const recordedCatalog = (): Record<string, any> =>
  JSON.parse(readFileSync(join(import.meta.dirname, '../fixtures/catalog-21.2.json'), 'utf8')) as Record<string, any>;

const envelope = (errCode: number, message: string) => ({ __ERROR: [{ errCode, message, componentSignature: 'dbmg' }] });

/**
 * In-memory stand-in for the REST behaviour that the offline engine depends on. It tests client logic
 * only; what 4D really does is covered by tests/protocol and tests/integration.
 */
export class MockServer {
  tables = new Map<string, Map<string, Row>>();
  log: { method: string; path: string; body?: any }[] = [];
  catalog = recordedCatalog();
  session = 'S1';
  valid = new Set<string>();
  sets = new Map<string, { dataClass: string; keys: string[] }>();
  /** Decides per request whether the answer (`after`) or the request itself (`before`) gets lost. */
  fault: (request: { method: string; path: string; body?: any }) => Fault = () => undefined;
  delayMs = 0;
  feed: { ID: number; dataClass: string; key: string; operation: string }[] = [];
  floor = 0;
  epoch = 'E1';
  covered = ['Employees', 'Companies'];
  ledger = new Map<string, unknown>();
  actionRuns = 0;
  user = 'u1';
  private ts = 0;
  private ids = 0;

  constructor(options: { companion?: boolean } = {}) {
    if (!options.companion) this.catalog['singletons'] = this.catalog['singletons'].filter((s: { name: string }) => s.name !== 'MobileCompanion');
    this.tables.set('Employees', new Map());
    this.tables.set('Companies', new Map());
  }

  readonly transport = new CustomTransport((request) => this.handle(request));

  seed(dataClass: string, rows: Record<string, unknown>[]): void { for (const row of rows) this.write(dataClass, String(row['ID']), row); }

  /** A change made by somebody else. */
  write(dataClass: string, key: string, values: Record<string, unknown>): Row {
    const table = this.tables.get(dataClass)!;
    const old = table.get(key);
    const row = { ...old, ...values, ID: Number(key), __STAMP: (old?.__STAMP ?? 0) + 1, __TS: ++this.ts } as Row;
    table.set(key, row);
    this.feed.push({ ID: this.feed.length + 1, dataClass, key, operation: old ? 'update' : 'create' });
    return row;
  }
  remove(dataClass: string, key: string): void {
    this.tables.get(dataClass)!.delete(key);
    this.feed.push({ ID: this.feed.length + 1, dataClass, key, operation: 'delete' });
  }
  rows(dataClass: string): Row[] { return [...this.tables.get(dataClass)!.values()]; }
  writes(): string[] { return this.log.filter((l) => /\$method=(update|delete)/.test(l.path)).map((l) => l.path); }

  private entity(dataClass: string, row: Row, attributes?: string[], update = false): Record<string, unknown> {
    const { __STAMP, __TS, ...values } = row;
    const picked = Object.fromEntries(Object.entries(values).filter(([n, v]) => (!attributes || attributes.includes(n)) && !(update && v === null)));
    return {
      ...(update ? { __STATUS: { success: true } } : {}), __DATACLASS: dataClass, __entityModel: dataClass, __KEY: String(row['ID']), __STAMP,
      __TIMESTAMP: update ? '!!2026-01-01!!' : new Date(1_700_000_000_000 + __TS).toISOString(), ...picked,
    };
  }

  private select(dataClass: string, filter: string | null, params: unknown[]): Row[] {
    let rows = this.rows(dataClass).sort((a, b) => Number(a['ID']) - Number(b['ID']));
    for (const term of (filter ?? '').replace(/^"|"$/g, '').split(' AND ')) {
      const match = /^\(*\s*([\w.]+)\s*(===|=|in|<|>)\s*:(\d+)\s*\)*$/.exec(term.trim());
      if (!term.trim()) continue;
      if (!match) throw new Error(`Mock cannot evaluate ${term}`);
      const [, name, op, n] = match;
      const wanted = params[Number(n) - 1] as any;
      rows = rows.filter((r) => { const v = r[name!] as any; return op === 'in' ? wanted.includes(v) : op === '<' ? v < wanted : op === '>' ? v > wanted : v === wanted; });
    }
    return rows;
  }

  private async handle(request: HttpRequest): Promise<HttpResponse> {
    const url = new URL(request.url);
    const path = decodeURIComponent(url.pathname).replace(/^\/rest\//, '');
    const query = url.searchParams;
    const body = typeof request.body === 'string' ? JSON.parse(request.body) : request.body;
    const entry = { method: request.method, path: path + decodeURIComponent(url.search), body };
    this.log.push(entry);
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    const fault = this.fault(entry);
    if (fault === 'before') throw new Error('connection lost');
    const [status, answer, cookies] = this.respond(request, path, query, body);
    if (fault === 'after') throw new Error('answer lost');
    return { status, headers: { 'content-type': 'application/json' }, data: JSON.stringify(answer), setCookies: cookies ?? [] };
  }

  private respond(request: HttpRequest, path: string, query: URLSearchParams, body: any): [number, unknown, string[]?] {
    if (path === '$catalog/$all') return [200, this.catalog];
    if (path === '$catalog/authentify') {
      const [credentials] = body;
      if (credentials.password === 'wrong') return [200, { result: { success: false, statusText: 'Invalid credentials' } }];
      if (credentials.kind === 'mobile') return [200, { result: { success: false, verify: true, statusText: 'Code sent' } }];
      if (credentials.kind === 'verify' && credentials.code !== '123456') return [200, { result: { success: false, statusText: 'Invalid code' } }];
      this.session = `S${++this.ids}`;
      this.valid.add(this.session);
      this.user = credentials.name ?? 'u1';
      return [200, { result: { success: true, verify: false, statusText: '', userInfo: { userId: this.user } } }, [`4DSID_Mock=${this.session}; Path=/; HttpOnly; Max-Age=28800`]];
    }
    const cookie = /4DSID_Mock=(\w+)/.exec(request.headers['Cookie'] ?? '')?.[1];
    if (!cookie || !this.valid.has(cookie)) return [401, envelope(1651, 'Not logged in')];
    if (path === '$info') return [200, { privileges: ['read'] }];
    if (path === '$entityset/$release') { for (const id of body) this.sets.delete(id); return [200, { ok: true }]; }
    if (path.startsWith('$singleton/MobileCompanion/')) return this.companion(path.split('/')[2]!, body);
    if (path.startsWith('$catalog/')) return [200, { result: body }];

    const [, dataClass = '', key, rest] = /^([^/(]+)(?:\(([^)]*)\))?(?:\/(.*))?$/.exec(path) ?? [];
    const table = this.tables.get(dataClass);
    if (!table) return [404, envelope(1800, 'Unknown dataclass')];
    const method = query.get('$method');
    const attributes = query.get('$attributes')?.split(',');
    const params = query.has('$params') ? JSON.parse(query.get('$params')!.replace(/^'|'$/g, '')) as unknown[] : [];
    if (method === 'update') {
      const known = body.__KEY === undefined ? undefined : table.get(String(body.__KEY));
      if (body.__KEY !== undefined && !known) return [400, envelope(1542, 'Entity not found')];
      if (known && body.__STAMP !== undefined && body.__STAMP !== known.__STAMP) {
        return [400, { ...this.entity(dataClass, known), __STATUS: { success: false, status: 2, statusText: 'Stamp has changed' }, ...envelope(1263, 'Stamp has changed') }];
      }
      if (typeof body.salary === 'number' && body.salary < 0) return [400, { __STATUS: { success: false, status: 7 }, ...envelope(4001, 'Salary cannot be negative') }];
      const { __KEY, __STAMP, ...values } = body;
      if (values.clientRef && this.rows(dataClass).some((r) => r['clientRef'] === values.clientRef && r !== known)) return [400, envelope(1088, 'Duplicate key')];
      const next = __KEY ?? String(Math.max(0, ...this.rows(dataClass).map((r) => Number(r['ID']))) + 1);
      return [200, this.entity(dataClass, this.write(dataClass, String(next), values), undefined, true)];
    }
    if (method === 'delete') {
      if (key !== undefined) { if (!table.has(key)) return [404, envelope(1542, 'Entity not found')]; this.remove(dataClass, key); return [200, { ok: true }]; }
      for (const row of this.select(dataClass, query.get('$filter'), params)) this.remove(dataClass, String(row['ID']));
      return [200, { __ENTITIES: [], __COUNT: 0, __FIRST: 0 }];
    }
    if (key !== undefined) { const row = table.get(key); return row ? [200, this.entity(dataClass, row, attributes)] : [404, envelope(1542, 'Entity not found')]; }
    const skip = Number(query.get('$skip') ?? 0), top = Number(query.get('$top') ?? 100);
    const list = (rows: Row[], extra = {}): [number, unknown] => [200, {
      __DATACLASS: dataClass, __COUNT: rows.length, __FIRST: skip, __ENTITIES: rows.slice(skip, skip + top).map((r) => this.entity(dataClass, r, attributes)), ...extra,
    }];
    if (rest?.startsWith('$entityset/')) {
      const set = this.sets.get(rest.slice(11));
      return set ? list(set.keys.flatMap((k) => table.get(k) ?? [])) : [404, envelope(1802, 'Entity set not found')];
    }
    const rows = this.select(dataClass, query.get('$filter'), params);
    if (method !== 'entityset') return list(rows);
    const id = `SET${++this.ids}`;
    this.sets.set(id, { dataClass, keys: rows.map((r) => String(r['ID'])) });
    return list(rows, { __ENTITYSET: `/rest/${dataClass}/$entityset/${id}` });
  }

  private companion(fn: string, [first, second, third]: any[]): [number, unknown] {
    const head = this.feed.length;
    if (fn === 'changes') {
      const base = { version: 1, epoch: this.epoch, cursor: head, changes: [] as unknown[], hasMore: false, reset: false, covered: this.covered.filter((c) => second.dataClasses.includes(c)) };
      if (first === null) return [200, { result: base }];
      if (first < this.floor || (second.epoch && second.epoch !== this.epoch)) return [200, { result: { ...base, reset: true } }];
      const all = this.feed.filter((c) => c.ID > first);
      const page = all.slice(0, second.limit);
      const changes = page.filter((c) => second.dataClasses.includes(c.dataClass)).map(({ ID, ...c }) => ({ ...c, stamp: ID }));
      return [200, { result: { ...base, changes, cursor: page.at(-1)?.ID ?? head, hasMore: all.length > page.length } }];
    }
    if (fn === 'runAction') {
      if (this.ledger.has(first)) return [200, { result: { ...(this.ledger.get(first) as object), replayed: true } }];
      this.actionRuns++;
      const outcome = { success: true, statusText: '', result: { name: second, params: third } };
      this.ledger.set(first, outcome);
      return [200, { result: { ...outcome, replayed: false } }];
    }
    return [404, envelope(1800, 'Unknown function')];
  }
}
