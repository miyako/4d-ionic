import { Capacitor, CapacitorCookies } from '@capacitor/core';
import { createFourD, forceLogin, FourDError } from '@miyako/four-d';
import { FourDCapacitor } from '@miyako/four-d-capacitor/auto';
import { createOfflineClient, ManualConnectivity } from '@miyako/four-d-offline';

declare const __TEST_USERS__: { users: { login: string; password: string }[] };
const BASE = 'http://localhost:38080';
const user = (login: string) => { const u = __TEST_USERS__.users.find((x) => x.login === login)!; return { name: u.login, password: u.password }; };

async function context(id: string) {
  const platform = await FourDCapacitor.create({ databaseName: `test-${id}`, contextId: id });
  const client = createFourD({ baseUrl: BASE, contextId: id, transport: platform.transport, cookieStore: platform.cookies, session: { ...platform.session, keepCookieOnLogout: false }, auth: forceLogin({ logoutFunction: 'logout' }), security: { allowInsecureLocalhost: true } });
  const network = new ManualConnectivity(true);
  const offline = createOfflineClient({ client, store: platform.sqlite, blobs: platform.blobs, connectivity: network, autoSync: false, scopes: { Employees: { mode: 'mirror', idempotencyAttribute: 'clientRef' } } });
  return { platform, client, offline, network, employees: offline.dataclass<any>('Employees') };
}
const check = (ok: unknown, what: string) => { if (!ok) throw new Error(`failed: ${what}`); };
const equal = (a: unknown, b: unknown) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${JSON.stringify(a)} is not ${JSON.stringify(b)}`); };

/**
 * Runs inside the app against the reference server, once before and once after a restart of the process.
 * The runner in tests/native-ios reads the lines that start with NATIVE-TEST.
 */
export async function run(app: HTMLElement): Promise<void> {
  const phase = localStorage.getItem('native-phase') === '2' ? 2 : 1;
  const list = app.appendChild(document.createElement('pre'));
  const report = (line: object) => { console.log(`NATIVE-TEST ${JSON.stringify(line)}`); list.textContent += `${JSON.stringify(line)}\n`; };
  const test = async (name: string, work: () => Promise<void>) => {
    const from = Date.now();
    try { await work(); report({ phase, name, ok: true, ms: Date.now() - from }); } catch (error) {
      report({ phase, name, ok: false, error: String(error), kind: error instanceof FourDError ? [error.kind, error.reason, error.httpStatus, String(error.cause)] : undefined });
    }
  };
  const a = await context('a'), b = await context('b');
  const E = a.client.dataclass<any>('Employees');
  const key = `native-${Capacitor.getPlatform()}`;

  if (phase === 1) {
    await test('runs on a native platform', async () => { check(Capacitor.isNativePlatform(), 'native'); });
    await test('logs in, reads and pages', async () => {
      await a.client.auth.login(user('admin'));
      equal(await E.query().count(), 12);
      equal((await E.query({ orderBy: 'ID asc', top: 2 }).fetch()).entities.map((e) => e.key), ['1', '2']);
    });
    await test('compute, null and scalar answers survive native JSON parsing', async () => {
      equal(await E.compute('salary', 'count'), 12);
      equal(await E.call('findByRef', ['none']), null);
      equal((await E.query().distinct('companyID')), [1, 2, 3]);
    });
    await test('reserved characters and Unicode in keys and parameters', async () => {
      const P = a.client.dataclass<any>('商品');
      for (const k of ['B 2/3', "C(4),'5", '商品-6', 'D,7']) equal((await P.get(k)).key, k);
      equal(await E.where('lastName === :1', [`O'Neil "x" \\ 日本 & +%20#?`]).count(), 0);
    });
    await test('typed errors', async () => {
      const e = await E.get(9999).catch((x: unknown) => x as FourDError);
      equal([(e as FourDError).kind, (e as FourDError).httpStatus], ['notFound', 404]);
    });
    await test('uploads and downloads bytes', async () => {
      const bytes = Uint8Array.from({ length: 70_000 }, (_, i) => (i * 7) % 256);
      const resume = await a.client.media.uploadBlob(bytes);
      const e = await E.create({ lastName: 'Native', clientRef: `${key}-media`, companyID: 1, resume });
      const back = (await e.media('resume')!.load())!.bytes;
      await e.delete();
      equal([back.length, back.every((v: number, i: number) => v === bytes[i])], [bytes.length, true]);
    });
    await test('two sessions on one server stay apart in parallel', async () => {
      await b.client.auth.login(user('staff'));
      const B = b.client.dataclass<any>('Employees');
      const counts = await Promise.all([E.query().count(), B.query().count(), E.query().count(), B.query().count(), E.query().count(), B.query().count()]);
      equal(counts, [12, 4, 12, 4, 12, 4]);
    });
    await test('the native cookie jar is empty', async () => { equal(Object.keys(await CapacitorCookies.getCookies({ url: BASE })).filter((n) => n.startsWith('4DSID')), []); });
    await test('renews a lost session silently', async () => {
      await a.platform.cookies!.clear(a.client.rest.uri.root);
      const keys = await Promise.all([1, 2, 3].map(async (k) => (await E.get(k)).key));
      equal(keys, ['1', '2', '3']);
    });
    await test('SQLite rolls back a failing transaction', async () => {
      const store = a.platform.sqlite;
      await store.apply([{ op: 'put', collection: 'probe|x', key: '1', value: { t: "it's 日本" } }]);
      const circular: any = {}; circular.self = circular;
      await store.apply([{ op: 'delete', collection: 'probe|x', key: '1' }, { op: 'put', collection: 'probe|x', key: '2', value: circular }]).then(() => check(false, 'must fail'), () => undefined);
      equal(await store.all('probe|x'), [{ t: "it's 日本" }]);
      await store.apply([{ op: 'clearPrefix', prefix: 'probe|' }]);
    });
    await test('files round-trip', async () => {
      await a.platform.blobs.put('t|1', new Uint8Array([0, 255, 3]));
      equal([...(await a.platform.blobs.get('t|1'))!], [0, 255, 3]);
      await a.platform.blobs.removePrefix('t|');
      equal(await a.platform.blobs.get('t|1'), undefined);
    });
    await test('mirrors, then works offline', async () => {
      await a.offline.sync();
      a.network.set(false);
      await a.employees.create({ lastName: 'Restart', clientRef: key, companyID: 1 });
      equal([(await a.employees.query()).count, (await a.offline.pending()).length], [13, 1]);
    });
    localStorage.setItem('native-phase', '2');
  } else {
    localStorage.removeItem('native-phase');
    await test('the session survives the restart', async () => {
      await a.client.connect(); await b.client.connect();
      equal([a.client.state.status, b.client.state.status, a.client.auth.identity === b.client.auth.identity], ['ready', 'ready', false]);
      equal(await E.query().count(), 12);
    });
    await test('local records and unsent work survive the restart', async () => {
      equal([(await a.employees.query()).count, (await a.offline.pending()).length], [13, 1]);
      const r = await a.offline.sync();
      equal([r.pushed, r.failed, r.unknown], [1, 0, 0]);
      equal(await E.where('clientRef = :1', [key]).count(), 1);
      await E.deleteWhere('clientRef = :1', [key]);
    });
    await test('logout clears one context only', async () => {
      await a.client.auth.logout({ discardPending: true });
      equal([a.client.state.status, await a.platform.cookies!.getCookies(a.client.rest.uri.root)], ['guest', []]);
      equal(await b.client.dataclass('Employees').query().count(), 4);
      const again = await context('a');
      await again.client.connect();
      equal(again.client.state.status, 'guest');
      await b.client.auth.logout({ discardPending: true });
    });
  }
  report({ phase, done: true });
}
