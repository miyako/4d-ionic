import type { HttpRequest } from '@miyako/four-d';
import { createFourD, forceLogin, PersistentCookieStore } from '@miyako/four-d';
import {
  bindAppLifecycle, CapacitorHttpTransport, capacitorSqliteDriver, filesystemBlobStore, networkConnectivity, PushRegistration, secureSecretStore, splitSetCookie,
} from '@miyako/four-d-capacitor';
import { SqliteStore } from '@miyako/four-d-offline';
import { describe, expect, it, vi } from 'vitest';
import { MockServer } from '../support/mock-server';

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const request = (over: Partial<HttpRequest> = {}): HttpRequest => ({ url: 'https://s.example/rest/x', method: 'GET', headers: {}, responseType: 'text', timeoutMs: 1000, ...over }) as HttpRequest;

describe('CapacitorHttpTransport', () => {
  const make = (answer: (o: any) => any, platform = 'ios') => {
    const log: string[] = [];
    let active = 0, peak = 0;
    const http = { request: vi.fn(async (o: any) => { log.push(`send ${o.headers.Cookie ?? '-'}`); peak = Math.max(peak, ++active); await tick(2); active--; return { status: 200, headers: {}, url: o.url, data: '', ...answer(o) }; }) };
    const cookies = { clearCookies: vi.fn(async () => { log.push('clear'); }) };
    return { transport: new CapacitorHttpTransport({ http, cookies, platform }), http, log, peak: () => peak };
  };
  it('splits joined cookies without breaking dates', () => {
    expect(splitSetCookie('a=1; Expires=Wed, 21 Oct 2026 07:28:00 GMT; Path=/, b=2; HttpOnly')).toEqual(['a=1; Expires=Wed, 21 Oct 2026 07:28:00 GMT; Path=/', 'b=2; HttpOnly']);
  });
  it('restores JSON text that the native layer parsed', async () => {
    const { transport, http } = make(() => ({ data: { a: [1, null] }, headers: { 'Set-Cookie': 'a=1, b=2', 'Content-Type': 'application/json' } }));
    const r = await transport.send(request());
    expect(r).toMatchObject({ data: '{"a":[1,null]}', setCookies: ['a=1', 'b=2'], headers: { 'content-type': 'application/json' } });
    expect(http.request.mock.calls[0]![0]).toMatchObject({ disableRedirects: true, responseType: 'text' });
  });
  it('sends and receives bytes', async () => {
    const { transport, http } = make(() => ({ data: 'AP8B' }));
    const progress: number[] = [];
    const r = await transport.send(request({ method: 'POST', body: new Uint8Array([0, 255, 1]), responseType: 'binary', onProgress: (p) => progress.push(p.loaded) }));
    expect(http.request.mock.calls[0]![0]).toMatchObject({ data: 'AP8B', dataType: 'file' });
    expect(r.data).toEqual(new Uint8Array([0, 255, 1]));
    expect(progress).toEqual([0, 3, 3]);
  });
  it('reads Android error bodies as text', async () => {
    const { transport } = make(() => ({ status: 404, data: 'oops' }), 'android');
    expect(new TextDecoder().decode((await transport.send(request({ responseType: 'binary' }))).data as Uint8Array)).toBe('oops');
  });
  it('keeps sessions apart and lets one session run in parallel', async () => {
    const { transport, log, peak } = make(() => ({}));
    const go = (Cookie?: string) => transport.send(request({ headers: Cookie ? { Cookie } : {} }));
    await Promise.all([go('a'), go('a'), go('b'), go('b'), go(), go()]);
    expect(peak()).toBe(2);
    const sends = log.filter((l) => l.startsWith('send'));
    expect(sends).toEqual(['send a', 'send a', 'send b', 'send b', 'send -', 'send -']);
    expect(log[0]).toBe('clear');
    expect(log.at(-1)).toBe('clear');
    expect(log.slice(log.lastIndexOf('send b'), log.indexOf('send -'))).toContain('clear');
  });
  it('releases the lane after a failure', async () => {
    let fail = true;
    const { transport } = make(() => { if (fail) throw new Error('offline'); return {}; });
    await expect(transport.send(request())).rejects.toThrow('offline');
    fail = false;
    expect((await transport.send(request())).status).toBe(200);
  });
});

describe('adapters', () => {
  it('reports network changes once', async () => {
    let emit!: (s: { connected: boolean }) => void;
    const remove = vi.fn(async () => undefined);
    const net = networkConnectivity({ getStatus: async () => ({ connected: true }), addListener: async (_e, l) => { emit = l; return { remove }; } });
    const seen: boolean[] = [];
    const off = net.onChange((v) => seen.push(v));
    emit({ connected: false }); emit({ connected: false }); emit({ connected: true });
    off(); emit({ connected: false });
    await tick();
    expect(seen).toEqual([false, true]);
    expect(remove).toHaveBeenCalledOnce();
    expect(await net.online()).toBe(true);
  });
  it('keeps secrets on this device and out of iCloud', async () => {
    const plugin = { get: vi.fn(async () => null), set: vi.fn(async () => undefined), remove: vi.fn(async () => true) };
    const secrets = secureSecretStore(plugin);
    expect(await secrets.get('k')).toBeNull();
    await secrets.set('k', 'v');
    expect(plugin.set).toHaveBeenCalledWith('k', 'v', false, false, 1);
  });
  it('restores cookies from secret storage after a restart', async () => {
    const values = new Map<string, string>();
    const secrets = { get: async (k: string) => values.get(k) ?? null, set: async (k: string, v: string) => { values.set(k, v); }, remove: async (k: string) => { values.delete(k); } };
    await new PersistentCookieStore(secrets, 'x').setCookies('https://s.example/rest', ['4DSID_x=abc; Path=/; HttpOnly']);
    expect(await new PersistentCookieStore(secrets, 'x').getCookies('https://s.example/rest/y')).toEqual(['4DSID_x=abc']);
    expect(await new PersistentCookieStore(secrets, 'other').getCookies('https://s.example/rest/y')).toEqual([]);
  });
  const sqlite = () => {
    const calls: string[] = [];
    let open = false;
    const plugin: any = {
      createConnection: vi.fn(async () => { calls.push('create'); if (open) throw new Error('already exists'); open = true; }),
      closeConnection: vi.fn(async () => { calls.push('close'); open = false; }),
      open: vi.fn(async () => { calls.push('open'); }), isSecretStored: vi.fn(async () => ({ result: false })), setEncryptionSecret: vi.fn(async () => undefined),
      query: vi.fn(async () => { calls.push('query'); await tick(); calls.push('query-end'); return { values: [{ ios_columns: ['a'] }, { a: 1 }] }; }),
      executeSet: vi.fn(async () => { calls.push('set'); await tick(); calls.push('set-end'); }), execute: vi.fn(async () => { calls.push('execute'); }),
    };
    return { plugin, calls, leaveOpen: () => { open = true; } };
  };
  it('opens the database once, reopens a leftover connection and serializes calls', async () => {
    const { plugin, calls, leaveOpen } = sqlite();
    leaveOpen();
    const driver = capacitorSqliteDriver(plugin, { database: 'd' });
    const [rows] = await Promise.all([driver.query('SELECT a'), driver.transaction([{ sql: 'x', params: [1] }]), driver.transaction([{ sql: 'CREATE' }])]);
    expect(rows).toEqual([{ a: 1 }]);
    expect(calls).toEqual(['create', 'close', 'create', 'open', 'query', 'query-end', 'set', 'set-end', 'execute']);
    expect(plugin.setEncryptionSecret).not.toHaveBeenCalled();
  });
  it('creates a random passphrase for an encrypted database', async () => {
    const { plugin } = sqlite();
    await capacitorSqliteDriver(plugin, { database: 'd', encrypted: true }).query('SELECT 1');
    expect(plugin.setEncryptionSecret.mock.calls[0][0].passphrase).toHaveLength(44);
    expect(plugin.createConnection).toHaveBeenCalledWith(expect.objectContaining({ encrypted: true, mode: 'secret' }));
  });
  it('carries the offline store', async () => {
    const { plugin } = sqlite();
    plugin.query = async () => ({ values: [] });
    await new SqliteStore(capacitorSqliteDriver(plugin, { database: 'd' })).apply([{ op: 'put', collection: 'c', key: 'k', value: { n: 1 } }]);
    expect(plugin.executeSet.mock.calls.at(-1)[0]).toMatchObject({ transaction: true });
  });
  it('stores blobs under hashed names', async () => {
    const files = new Map<string, string>();
    const missing = () => { throw new Error('File does not exist'); };
    const blobs = filesystemBlobStore({
      writeFile: async (o) => { files.set(o.path, o.data); }, readFile: async (o) => ({ data: files.get(o.path) ?? missing() }), deleteFile: async (o) => { if (!files.delete(o.path)) missing(); },
      rmdir: async (o) => { for (const k of files.keys()) if (k.startsWith(`${o.path}/`)) files.delete(k); },
    });
    await blobs.put('user|secret-name', new Uint8Array([1, 2]));
    expect([...files.keys()][0]).not.toContain('secret');
    expect(await blobs.get('user|secret-name')).toEqual(new Uint8Array([1, 2]));
    await blobs.remove('user|nothing');
    await blobs.removePrefix('user|');
    expect(await blobs.get('user|secret-name')).toBeUndefined();
  });
});

describe('lifecycle and push', () => {
  const login = async (server = new MockServer({ companion: true })) => {
    const client = createFourD({ baseUrl: 'https://mock.example', transport: server.transport, auth: forceLogin(), app: { id: 'field' } });
    await client.auth.login({ name: 'u1', password: 'p' });
    return { client, server };
  };
  it('checks the session on return to the foreground', async () => {
    const { client } = await login();
    const revalidate = vi.spyOn(client.auth, 'revalidate').mockResolvedValue(undefined as never);
    let emit!: (s: { isActive: boolean }) => void;
    bindAppLifecycle({ addListener: async (_e, l) => { emit = l; return { remove: async () => undefined }; } }, client);
    emit({ isActive: false });
    expect(revalidate).not.toHaveBeenCalled();
    emit({ isActive: true });
    expect(revalidate).toHaveBeenCalledOnce();
  });
  it('registers a device per user and withdraws it before logout', async () => {
    const { client } = await login();
    const listeners: Record<string, (v: any) => void> = {};
    const values = new Map<string, string>();
    const log: string[] = [];
    const errors: unknown[] = [];
    const background = vi.fn();
    const push = new PushRegistration({
      client, platform: 'ios', onError: (e) => errors.push(e), offline: { background } as never,
      secrets: { get: async (k) => values.get(k) ?? null, set: async (k, v) => { values.set(k, v); }, remove: async () => undefined },
      backend: { register: async (d) => { log.push(`+${d.deviceId}`); }, unregister: async (id) => { log.push(`-${id}`); } },
      push: { checkPermissions: async () => ({ receive: 'prompt' }), requestPermissions: async () => ({ receive: 'granted' }), register: async () => undefined, addListener: async (e: string, l: any) => { listeners[e] = l; return { remove: async () => undefined }; } },
    });
    expect(await push.enable()).toBe('granted');
    listeners['registration']!({ value: 'tok' });
    listeners['registration']!({ value: 'tok' });
    await tick(5);
    listeners['pushNotificationReceived']!({});
    expect(background).toHaveBeenCalledOnce();
    await client.auth.logout();
    await client.auth.login({ name: 'u2', password: 'p' });
    await tick(5);
    const [first, second, third] = log;
    expect(log).toHaveLength(3);
    expect(second).toBe(first!.replace('+', '-'));
    expect(third).not.toBe(first);
    expect(errors).toEqual([]);
  });
  it('carries on when notifications are refused', async () => {
    const { client } = await login();
    const register = vi.fn();
    const push = new PushRegistration({ client, platform: 'ios', secrets: {} as never, push: { checkPermissions: async () => ({ receive: 'denied' }), register } as never });
    expect(await push.enable()).toBe('denied');
    expect(register).not.toHaveBeenCalled();
  });
});
