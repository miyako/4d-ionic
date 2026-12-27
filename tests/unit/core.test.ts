import { createHash } from 'node:crypto';
import {
  buildConnectLink, canTransition, Catalog, createFourD, CustomTransport, errorFromResponse, FourDContexts, forceLogin, mobileAuth,
  MemoryCookieStore, normalizeDate, parseBody, parseConnectLink, parseSetCookie, PersistentCookieStore, sha256, type FourDError, type HttpRequest, type HttpResponse, type SecretStore,
} from '@miyako/four-d';
import { describe, expect, it, vi } from 'vitest';
import { MockServer, recordedCatalog } from '../support/mock-server';

const memorySecrets = (): SecretStore & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, get: async (k) => data.get(k) ?? null, set: async (k, v) => { data.set(k, v); }, remove: async (k) => { data.delete(k); } };
};
const client = (server: MockServer, extra = {}) => createFourD({ baseUrl: 'https://mock.example', transport: server.transport, auth: forceLogin(), ...extra });
const caught = async (work: Promise<unknown>): Promise<FourDError> => work.then(() => { throw new Error('expected a failure'); }, (e) => e as FourDError);

describe('configuration', () => {
  it.each([
    ['http://server.example.com', undefined, /HTTPS/], ['ftp://x', undefined, /scheme/], ['nonsense', undefined, /Invalid/],
    ['https://u:p@x', undefined, /credentials/], ['http://localhost', undefined, /HTTPS/], ['http://evil.example', { allowInsecureLocalhost: true }, /HTTPS/],
    ['http://localhost.evil.example', { allowInsecureLocalhost: true }, /HTTPS/],
  ])('rejects %s', (baseUrl, security, message) => { expect(() => createFourD({ baseUrl, security })).toThrow(message); });
  it('allows loopback only when asked', () => { expect(() => createFourD({ baseUrl: 'http://127.0.0.1:8080', security: { allowInsecureLocalhost: true } })).not.toThrow(); });
  it('refuses persistence without a secret store', () => { expect(() => createFourD({ baseUrl: 'https://x', session: { persist: true } })).toThrow(/secrets/); });
});

describe('error mapping', () => {
  it.each([
    [401, { __ERROR: [{ errCode: 1651 }] }, 'auth', 'notLoggedIn'], [401, { __ERROR: [{ errCode: 1557 }] }, 'auth', 'forbidden'],
    [402, { __ERROR: [{ errCode: 1823 }] }, 'sessionLimit', undefined], [404, { __ERRORS: [{ errCode: 1802 }] }, 'notFound', 'entitySet'],
    [400, { __STATUS: { success: false, status: 2 } }, 'conflict', 'staleStamp'], [200, { __STATUS: { success: false, status: 3 } }, 'conflict', 'locked'],
    [400, { __STATUS: { success: false, status: 7 }, __ERROR: [{ errCode: 4001, message: 'No' }] }, 'rejected', undefined],
    [500, { __ERROR: [{ errCode: 54 }] }, 'server', undefined], [503, undefined, 'network', 'gateway'],
  ])('HTTP %i %j', (status, body, kind, reason) => {
    const error = errorFromResponse(status, body)!;
    expect([error.kind, error.reason, error.httpStatus]).toEqual([kind, reason, status]);
    expect(error.response).toBe(body);
  });
  it('accepts success', () => { expect(errorFromResponse(200, { __STATUS: { success: true } })).toBeUndefined(); });
  it('reads the damaged body of a session limit answer', () => {
    expect(parseBody('{"__ERROR":[{"errCode":1823,"message":"a } \\" b"}]}"}],"x":1}')).toEqual({ __ERROR: [{ errCode: 1823, message: 'a } " b' }] });
    expect(parseBody('<html>')).toBeUndefined();
  });
});

describe('dates and hashes', () => {
  it.each([['10!1!1960', '1960-01-10'], ['!!1960-01-10!!', '1960-01-10'], ['1960-01-10', '1960-01-10'], ['0!0!0', null], [null, null], ['text', 'text']])('%s', (a, b) => { expect(normalizeDate(a)).toBe(b); });
  it('matches the reference SHA-256', () => {
    for (const text of ['', 'abc', '商品', 'x'.repeat(55), 'x'.repeat(56), 'x'.repeat(64), 'y'.repeat(1000)]) expect(sha256(text)).toBe(createHash('sha256').update(text).digest('hex'));
  });
});

describe('cookies', () => {
  const url = 'https://a.example/rest/$info';
  it('honours domain, path, secure and expiry', async () => {
    const jar = new MemoryCookieStore();
    await jar.setCookies(url, ['A=1; Path=/', 'B=2; Path=/rest', 'C=3; Path=/other', 'D=4; Domain=evil.example', 'E=5; Path=/; Max-Age=0', 'WASID4D=6; Path=/; Expires=Wed, 21 Oct 2099 07:28:00 GMT']);
    expect(await jar.getCookies(url)).toEqual(['B=2', 'A=1', 'WASID4D=6']);
    expect(await jar.getCookies('https://b.example/rest')).toEqual([]);
    expect(await jar.getCookies('https://a.example/restaurant')).toEqual(['A=1', 'WASID4D=6']);
    await jar.setCookies(url, ['A=; Path=/; Max-Age=0']);
    expect(await jar.getCookies(url)).toEqual(['B=2', 'WASID4D=6']);
    await jar.clear(url);
    expect(await jar.getCookies(url)).toEqual([]);
  });
  it('drops secure cookies on plain HTTP', () => { expect(parseSetCookie('A=1; Secure', 'http://localhost/')).toBeUndefined(); });
  it('persists per namespace and writes only changes', async () => {
    const secrets = memorySecrets();
    const set = vi.spyOn(secrets, 'set');
    const one = new PersistentCookieStore(secrets, 'one');
    await one.setCookies(url, ['S=1; Path=/']); await one.setCookies(url, ['S=1; Path=/']);
    expect(set).toHaveBeenCalledTimes(1);
    expect(await new PersistentCookieStore(secrets, 'one').getCookies(url)).toEqual(['S=1']);
    expect(await new PersistentCookieStore(secrets, 'two').getCookies(url)).toEqual([]);
  });
});

describe('session', () => {
  it('logs in, reuses the session and logs out', async () => {
    const server = new MockServer();
    server.seed('Employees', [{ ID: 1, lastName: 'A' }]);
    const db = client(server);
    const seen: string[] = [];
    db.on('state', ({ state }) => seen.push(state.status));
    await db.connect();
    await db.auth.login({ name: 'u1', password: 'p' });
    expect((await db.dataclass('Employees').get(1)).get('lastName')).toBe('A');
    await db.auth.logout();
    expect(seen).toEqual(['probing', 'guest', 'authenticating', 'ready', 'guest']);
    expect((await caught(db.dataclass('Employees').get(1))).kind).toBe('auth');
  });
  it('refuses anything but an explicit success', async () => {
    for (const answer of ['"ok"', '{"result":true}', '{"result":{"ok":true}}', '{"result":{"success":"true"}}']) {
      const transport = new CustomTransport(async () => ({ status: 200, headers: {}, data: answer }));
      const db = createFourD({ baseUrl: 'https://x', transport, auth: forceLogin() });
      expect((await caught(db.auth.login({}))).kind).toBe('auth');
      expect(db.state.status).toBe('denied');
    }
  });
  it('renews an expired session once for many parallel requests', async () => {
    const server = new MockServer();
    server.seed('Employees', [{ ID: 1 }, { ID: 2 }]);
    const db = client(server);
    await db.auth.login({ name: 'u1', password: 'p' });
    await db.catalog();
    server.valid.clear(); server.delayMs = 5; server.log = [];
    const rows = await Promise.all(Array.from({ length: 10 }, (_, i) => db.dataclass('Employees').get((i % 2) + 1)));
    expect(rows).toHaveLength(10);
    expect(server.log.filter((l) => l.path === '$catalog/authentify')).toHaveLength(1);
  });
  it('starts a new session for another user, and keeps a cookie only after a confirmed logout', async () => {
    const server = new MockServer();
    const db = client(server, { session: { keepCookieOnLogout: true } });
    await db.auth.login({ name: 'admin', password: 'p' });
    await db.auth.login({ name: 'staff', password: 'p' });
    expect(server.log.filter((l) => l.path === '$catalog/authentify')).toHaveLength(2);
    await db.auth.logout();
    expect(await db.rest.hasCookies()).toBe(false);
    const confirmed = client(server, { auth: forceLogin({ logoutFunction: 'logout' }), session: { keepCookieOnLogout: true } });
    await confirmed.auth.login({ name: 'admin', password: 'p' });
    await confirmed.auth.logout();
    expect(await confirmed.rest.hasCookies()).toBe(true);
  });
  it('replays a write rejected as not logged in, because it was never executed', async () => {
    const server = new MockServer();
    const db = client(server);
    await db.auth.login({ name: 'u1', password: 'p' });
    server.valid.clear();
    await db.dataclass('Employees').create({ lastName: 'N' });
    expect(server.rows('Employees')).toHaveLength(1);
  });
  it('never repeats a write whose answer was lost', async () => {
    const server = new MockServer();
    const db = client(server);
    await db.auth.login({ name: 'u1', password: 'p' });
    server.fault = (r) => (r.path.includes('$method=update') ? 'after' : undefined);
    const error = await caught(db.dataclass('Employees').create({ lastName: 'N' }));
    expect([error.kind, error.ambiguous]).toEqual(['network', true]);
    expect(server.writes()).toHaveLength(1);
  });
  it('stops after refused credentials instead of trying again and again', async () => {
    const server = new MockServer();
    let password = 'p';
    const db = client(server, { session: { credentials: async () => ({ name: 'u1', password }) } });
    await db.connect();
    expect(db.state.status).toBe('ready');
    password = 'wrong'; server.valid.clear(); server.log = [];
    const results = await Promise.allSettled([1, 2, 3].map((k) => db.dataclass('Employees').get(k)));
    expect(results.every((r) => r.status === 'rejected')).toBe(true);
    expect(server.log.filter((l) => l.path === '$catalog/authentify')).toHaveLength(1);
    expect(db.state.status).toBe('denied');
  });
  it('does not repeat a request as another user', async () => {
    const server = new MockServer();
    let name = 'u1';
    const db = client(server, { session: { credentials: async () => ({ name, password: 'p' }) } });
    await db.connect();
    name = 'u2'; server.valid.clear();
    expect((await caught(db.dataclass('Employees').get(1))).reason).toBe('identityChanged');
  });
  it('keeps the login across restarts without storing credentials', async () => {
    const server = new MockServer();
    const secrets = memorySecrets();
    const session = { persist: true, secrets };
    await client(server, { session }).auth.login({ name: 'u1', password: 'top-secret' });
    expect(JSON.stringify([...secrets.data])).not.toContain('top-secret');
    server.log = [];
    const next = client(server, { session });
    await next.connect();
    expect(next.state).toMatchObject({ status: 'ready', userInfo: { userId: 'u1' } });
    expect(server.log.some((l) => l.path === '$catalog/authentify')).toBe(false);
    await next.auth.logout();
    expect(secrets.data.size).toBe(0);
  });
  it('handles the verification step', async () => {
    const server = new MockServer();
    const db = client(server, { auth: mobileAuth() });
    expect((await db.auth.login({ email: 'a@example.test' })).pendingVerify).toBe(true);
    expect(db.state.status).toBe('pendingVerify');
    await caught(db.auth.verify('000000'));
    expect(db.state.status).toBe('pendingVerify');
    await db.auth.verify('123456');
    expect(db.state.status).toBe('ready');
  });
  it('keeps contexts on one server apart', async () => {
    const server = new MockServer();
    const secrets = memorySecrets();
    const contexts = new FourDContexts({ transport: server.transport, session: { persist: true, secrets } });
    const a = contexts.add({ id: 'a', server: 'https://mock.example', auth: forceLogin() });
    const b = contexts.add({ id: 'b', server: 'https://mock.example', auth: forceLogin() });
    await a.auth.login({ name: 'u1', password: 'p' });
    expect((await caught(b.dataclass('Employees').get(1))).kind).toBe('auth');
    await b.auth.login({ name: 'u2', password: 'p' });
    expect([a.auth.identity, b.auth.identity]).toEqual(['u1', 'u2']);
    await contexts.activate('a');
    await contexts.remove('a');
    expect([contexts.active, b.auth.identity]).toEqual([undefined, 'u2']);
    expect(await b.rest.hasCookies()).toBe(true);
  });
  it('logs neither values nor secrets', async () => {
    const server = new MockServer();
    const lines: unknown[] = [];
    const db = client(server, { logger: { log: (e: unknown) => lines.push(e) } });
    await db.auth.login({ name: 'u1', password: 'top-secret' });
    await db.dataclass('Employees').where('clientRef = :1', ['private-value']).fetch();
    await caught(db.dataclass('Employees').get('private-key'));
    expect(JSON.stringify(lines)).not.toMatch(/top-secret|private|4DSID/);
  });
});

describe('transport handling', () => {
  const respond = (fn: (r: HttpRequest, n: number) => Partial<HttpResponse>) => { let n = 0; const seen: HttpRequest[] = []; return { seen, transport: new CustomTransport(async (r) => { seen.push(r); return { status: 200, headers: {}, data: '{}', ...fn(r, n++) }; }) }; };
  it('follows redirects on the same origin with the new cookie', async () => {
    const { seen, transport } = respond((_, n) => (n === 0 ? { status: 302, headers: { location: '/rest/$info?x=1' }, setCookies: ['S=1; Path=/'] } : {}));
    const db = createFourD({ baseUrl: 'https://x.example', transport });
    await db.rest.json(db.rest.uri.info());
    expect(seen[1]).toMatchObject({ url: 'https://x.example/rest/$info?x=1', headers: { Cookie: 'S=1' } });
  });
  it('never takes the session to another origin', async () => {
    const { seen, transport } = respond(() => ({ status: 302, headers: { location: 'https://evil.example/' } }));
    const db = createFourD({ baseUrl: 'https://x.example', transport });
    expect((await caught(db.rest.json(db.rest.uri.info()))).reason).toBe('foreignOrigin');
    expect((await caught(db.rest.json('https://evil.example/rest'))).reason).toBe('foreignOrigin');
    expect(seen).toHaveLength(1);
  });
  it('gives up after the timeout even when the transport does not', async () => {
    const db = createFourD({ baseUrl: 'https://x.example', transport: new CustomTransport(() => new Promise(() => undefined)), timeout: { requestMs: 20 } });
    expect(await caught(db.rest.json(db.rest.uri.info()))).toMatchObject({ kind: 'network', reason: 'timeout' });
  });
  it('cancels', async () => {
    const db = createFourD({ baseUrl: 'https://x.example', transport: new CustomTransport(() => new Promise(() => undefined)) });
    const controller = new AbortController();
    const work = caught(db.rest.json(db.rest.uri.info(), { signal: controller.signal }));
    controller.abort();
    expect((await work).kind).toBe('cancelled');
  });
  it('explains a page that is not JSON', async () => {
    const db = createFourD({ baseUrl: 'https://x.example', transport: respond(() => ({ data: '<html>' })).transport });
    expect((await caught(db.rest.json(db.rest.uri.info()))).kind).toBe('protocol');
  });
});

describe('entities and sets', () => {
  const setup = async () => { const server = new MockServer(); server.seed('Employees', Array.from({ length: 7 }, (_, i) => ({ ID: i + 1, lastName: `N${i + 1}`, salary: 1 }))); const db = client(server); await db.auth.login({ name: 'u1', password: 'p' }); return { server, db, E: db.dataclass<any>('Employees') }; };
  it('tracks changes', async () => {
    const { E } = await setup();
    const e = await E.get(1);
    e.set('lastName', 'X');
    expect([e.state, e.dirty, e.original('lastName')]).toEqual(['dirty', ['lastName'], 'N1']);
    e.set('lastName', 'N1');
    expect(e.state).toBe('clean');
    expect(() => e.set('fullName', 'x')).toThrow(/read-only/);
    expect(() => e.set('nope', 1)).toThrow(/no attribute/);
    e.set('salary', 5).revert();
    expect(e.get('salary')).toBe(1);
  });
  it('keeps edits made while a save is running', async () => {
    const { server, E } = await setup();
    const e = await E.get(1);
    server.delayMs = 10;
    const saving = e.set('lastName', 'X').save();
    e.set('salary', 9);
    await saving;
    expect([e.dirty, e.get('lastName'), e.get('salary')]).toEqual([['salary'], 'X', 9]);
  });
  it('requires a stamp for updates', async () => {
    const { E } = await setup();
    expect((await caught(E.save({ __KEY: 1, lastName: 'X' }))).reason).toBe('missingStamp');
    await E.save({ __KEY: 1, lastName: 'X' }, { force: true });
    expect((await E.get(1)).get('lastName')).toBe('X');
  });
  it('releases sets after an early exit, an error and a cancellation', async () => {
    const { server, E } = await setup();
    for await (const page of E.pages({ pageSize: 2 })) { expect(page.length).toBe(2); break; }
    await expect((async () => { for await (const _ of E.pages({ pageSize: 2 })) throw new Error('mine'); })()).rejects.toThrow('mine');
    const controller = new AbortController();
    await expect((async () => { for await (const _ of E.pages({ pageSize: 2, signal: controller.signal })) controller.abort(); })()).rejects.toMatchObject({ kind: 'cancelled' });
    expect(server.sets.size).toBe(0);
  });
  it('creates an expired set again and goes on', async () => {
    const { server, E } = await setup();
    const keys: string[] = [];
    for await (const page of E.pages({ pageSize: 3 })) { keys.push(...page.entities.map((e: any) => e.key)); server.sets.clear(); }
    expect(keys).toEqual(['1', '2', '3', '4', '5', '6', '7']);
  });
  it('releases open sets on logout', async () => {
    const { server, db, E } = await setup();
    await E.query().toEntitySet();
    await db.auth.logout();
    expect(server.sets.size).toBe(0);
  });
  it('never empties a class by accident', async () => { const { E } = await setup(); await expect(E.deleteWhere(' ')).rejects.toThrow(/filter/); });
});

describe('catalog', () => {
  it('has a hash that ignores order and physical details', () => {
    const a = recordedCatalog(), b = recordedCatalog();
    b['dataClasses'].reverse(); b['__UNIQID'] = 'other';
    for (const c of b['dataClasses']) { c.attributes.reverse(); c.tableNumber = 99; }
    expect(new Catalog(b).hash).toBe(new Catalog(a).hash);
  });
  it('names what changed', async () => {
    const before = new Catalog(recordedCatalog());
    const raw = recordedCatalog();
    raw['dataClasses'].find((c: any) => c.name === 'Employees').attributes.push({ name: 'extra2', kind: 'storage', type: 'string' });
    const after = new Catalog(raw);
    expect(after.diff({ hash: before.hash, dataClasses: before.dataClassHashes() })).toEqual({ changed: true, dataClasses: ['Employees'], datastore: false });
    const server = new MockServer();
    server.catalog = raw;
    const db = client(server, { schema: { hash: before.hash, dataClasses: before.dataClassHashes() } });
    const events: any[] = [];
    db.on('catalogChanged', (e) => events.push(e));
    await db.connect();
    expect(events).toMatchObject([{ dataClasses: ['Employees'] }]);
    expect((await caught(db.assertSchema())).kind).toBe('catalogChanged');
  });
});

describe('state machine and onboarding', () => {
  it('ends in disposed', async () => {
    expect(canTransition('ready', 'expired')).toBe(true);
    expect(canTransition('guest', 'syncing')).toBe(false);
    expect(canTransition('disposed', 'ready')).toBe(false);
    const db = client(new MockServer());
    await db.dispose();
    expect((await caught(db.catalog())).reason).toBe('disposed');
  });
  it('parses its own links and refuses suspicious ones', () => {
    const options = { schemes: ['myapp'] };
    const link = buildConnectLink('myapp', { server: 'https://server.example.com/', appId: 'field' });
    expect(parseConnectLink(link, options)).toEqual({ server: 'https://server.example.com', host: 'server.example.com', appId: 'field', environment: undefined });
    for (const bad of ['other://connect?server=https%3A%2F%2Fx', 'myapp://connect?server=http%3A%2F%2Fx', 'myapp://connect?server=https%3A%2F%2Fx&password=1',
      'myapp://connect?server=https%3A%2F%2Fu%3Ap%40x', 'myapp://connect?server=https%3A%2F%2Fa&server=https%3A%2F%2Fb', 'myapp://open?server=https%3A%2F%2Fx', 'myapp://connect?server=javascript%3Aalert(1)']) {
      expect(() => parseConnectLink(bad, options), bad).toThrow();
    }
    expect(() => parseConnectLink('myapp://connect?server=https%3A%2F%2Fx', { ...options, allowedHosts: ['y'] })).toThrow(/not allowed/);
  });
});
