import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFourD, forceLogin, type FourDError, type SecretStore } from '@miyako/four-d';
import { createOfflineClient, ManualConnectivity, MemoryBlobStore, MemoryStore, SqliteStore, type OfflineOptions, type OfflineProfile, type Store } from '@miyako/four-d-offline';
import { nodeSqliteDriver } from '@miyako/four-d-offline/node';
import { afterEach, describe, expect, it } from 'vitest';
import { MockServer } from '../support/mock-server';

const caught = async (work: Promise<unknown>): Promise<FourDError> => work.then(() => { throw new Error('expected a failure'); }, (e) => e as FourDError);
const directories: string[] = [];
afterEach(() => { for (const d of directories.splice(0)) rmSync(d, { recursive: true }); });
const file = () => { const d = mkdtempSync(join(tmpdir(), 'four-d-')); directories.push(d); return join(d, 'db.sqlite'); };
const secretsOf = (): SecretStore => { const m = new Map<string, string>(); return { get: async (k) => m.get(k) ?? null, set: async (k, v) => { m.set(k, v); }, remove: async (k) => { m.delete(k); } }; };

const MIRROR: OfflineProfile = {
  Employees: { mode: 'mirror', idempotencyAttribute: 'clientRef' },
  Companies: { mode: 'mirror' },
};
interface Setup { server?: MockServer; store?: Store; scopes?: OfflineProfile; user?: string; secrets?: SecretStore; login?: boolean; options?: Partial<OfflineOptions> }
async function setup(s: Setup = {}) {
  const server = s.server ?? new MockServer();
  if (!s.server) {
    server.seed('Companies', [{ ID: 1, name: 'Acme' }]);
    server.seed('Employees', [1, 2, 3].map((ID) => ({ ID, lastName: `N${ID}`, firstName: `F${ID}`, salary: ID * 10, clientRef: `c${ID}`, companyID: 1 })));
  }
  const store = s.store ?? new MemoryStore();
  const network = new ManualConnectivity(true);
  const client = createFourD({ baseUrl: 'https://mock.example', transport: server.transport, auth: forceLogin(), session: s.secrets ? { persist: true, secrets: s.secrets } : {} });
  const offline = createOfflineClient({ client, store, connectivity: network, scopes: s.scopes ?? MIRROR, autoSync: false, ...s.options });
  if (s.login !== false) await client.auth.login({ name: s.user ?? 'u1', password: 'p' });
  return { server, store, network, client, offline, get E() { return offline.dataclass<any>('Employees'); }, get C() { return offline.dataclass<any>('Companies'); } };
}

describe.each([['memory', () => new MemoryStore()], ['sqlite', () => new SqliteStore(nodeSqliteDriver(':memory:'))]] as const)('store: %s', (_, make) => {
  it('is atomic and scoped by prefix', async () => {
    const store = make();
    const circular: any = {}; circular.self = circular;
    await store.apply([{ op: 'put', collection: 'a|x', key: '1', value: { n: 1 } }, { op: 'put', collection: 'b|x', key: '1', value: 2 }]);
    await expect(store.apply([{ op: 'delete', collection: 'a|x', key: '1' }, { op: 'put', collection: 'a|x', key: '2', value: circular }])).rejects.toThrow();
    expect(await store.all('a|x')).toEqual([{ n: 1 }]);
    await store.apply([{ op: 'clearPrefix', prefix: 'a|' }]);
    expect([await store.get('a|x', '1'), await store.get('b|x', '1')]).toEqual([undefined, 2]);
  });
});

it('rolls back SQLite when a statement fails', async () => {
  const driver = nodeSqliteDriver(':memory:');
  const store = new SqliteStore(driver);
  await store.apply([{ op: 'put', collection: 'c', key: '1', value: 1 }]);
  await expect(driver.transaction([{ sql: 'DELETE FROM four_d_records' }, { sql: 'INSERT INTO missing VALUES (1)' }])).rejects.toThrow();
  expect(await store.get('c', '1')).toBe(1);
});

describe('mirror', () => {
  it('works offline and synchronizes create, update and delete', async () => {
    const { server, network, offline, client, E } = await setup();
    await offline.sync();
    network.set(false);
    expect(client.state.status).toBe('offlineReady');
    server.log = [];
    const created = await E.create({ lastName: 'New', salary: 5 });
    expect(created.key).toMatch(/^tmp:/);
    await E.update(created.key, { salary: 6 });
    await E.update('1', { lastName: 'Changed' });
    await E.delete('2');
    expect((await E.query({ orderBy: 'lastName desc', where: (v) => v.salary > 5 })).entities.map((e) => e.values.lastName)).toEqual(['New', 'N3', 'Changed']);
    expect(server.log).toEqual([]);
    expect((await caught(offline.sync())).kind).toBe('offline');
    network.set(true);
    const report = await offline.sync();
    expect(report).toMatchObject({ pushed: 3, conflicts: 0, failed: 0, unknown: 0, waiting: 0 });
    expect(server.rows('Employees').map((r) => [r['ID'], r['lastName'], r['salary']])).toEqual([[1, 'Changed', 10], [3, 'N3', 30], [4, 'New', 6]]);
    // The temporary key keeps working for a screen that still holds it.
    expect((await E.get(created.key)).key).toBe('4');
    expect(client.state.status).toBe('ready');
  });
  it('drops a record that was created and deleted offline', async () => {
    const { server, offline, E } = await setup();
    const e = await E.create({ lastName: 'X' });
    await E.delete(e.key);
    expect(await offline.pending()).toEqual([]);
    await offline.sync();
    expect(server.writes()).toEqual([]);
  });
  it('replaces temporary keys in dependent operations and records', async () => {
    const { server, offline, E, C } = await setup();
    const company = await C.create({ name: 'Fresh' });
    const employee = await E.create({ lastName: 'Dep', employer: { __KEY: company.key }, companyID: company.key as never });
    expect((await offline.sync()).pushed).toBe(2);
    const row = server.rows('Employees').find((r) => r['lastName'] === 'Dep')!;
    expect(row).toMatchObject({ employer: { __KEY: '2' }, companyID: 2 });
    expect((await E.get(employee.key)).values.companyID).toBe(2);
  });
  it('isolates a rejected operation', async () => {
    const { server, offline, E } = await setup();
    await offline.sync();
    await E.update('1', { salary: -1 });
    await E.update('2', { salary: 21 });
    expect(await offline.sync()).toMatchObject({ pushed: 1, failed: 1 });
    expect(server.rows('Employees')[1]!['salary']).toBe(21);
    const [op] = await offline.pending();
    expect(op).toMatchObject({ state: 'failed', error: { kind: 'rejected', codes: [4001] } });
    await E.update('1', { salary: 11 });
    expect(await offline.sync()).toMatchObject({ pushed: 1, failed: 0 });
    expect(server.rows('Employees')[0]!['salary']).toBe(11);
  });
  it('keeps the order of operations on one record behind a blocked one', async () => {
    const { server, offline, E } = await setup({ scopes: { Employees: { mode: 'mirror' }, Companies: { mode: 'mirror' } } });
    await offline.sync();
    server.fault = (r) => (r.body?.lastName === 'Lost' ? 'after' : undefined);
    const e = await E.create({ lastName: 'Lost' });
    await offline.sync();
    await E.update(e.key, { salary: 99 });
    await E.update('3', { salary: 31 });
    server.fault = () => undefined;
    const report = await offline.sync();
    expect(report).toMatchObject({ pushed: 1, unknown: 1, waiting: 1 });
    expect(server.rows('Employees').filter((r) => r['lastName'] === 'Lost')).toHaveLength(1);
  });
});

describe('lost answers', () => {
  it('does not duplicate a create that has an idempotency attribute', async () => {
    const { server, offline, E } = await setup();
    await offline.sync();
    let lost = false;
    server.fault = (r) => (!lost && r.path.includes('$method=update') ? ((lost = true), 'after') : undefined);
    const e = await E.create({ lastName: 'Once' });
    expect(await offline.sync()).toMatchObject({ unknown: 1 });
    expect(await offline.sync()).toMatchObject({ unknown: 0, pushed: 1 });
    expect(server.rows('Employees').filter((r) => r['lastName'] === 'Once')).toHaveLength(1);
    expect((await E.get(e.key)).pending).toBe(false);
  });
  it('sends the create again when it never arrived', async () => {
    const { server, offline, E } = await setup();
    await offline.sync();
    let lost = false;
    server.fault = (r) => (!lost && r.path.includes('$method=update') ? ((lost = true), 'before') : undefined);
    await E.create({ lastName: 'Once' });
    await offline.sync();
    await offline.sync();
    expect(server.rows('Employees').filter((r) => r['lastName'] === 'Once')).toHaveLength(1);
  });
  it('leaves a create without idempotency unknown until the user decides', async () => {
    const { server, offline, C } = await setup();
    await offline.sync();
    server.fault = (r) => (r.path.startsWith('Companies?$method=update') ? 'after' : undefined);
    await C.create({ name: 'Twice?' });
    for (let i = 0; i < 3; i++) await offline.sync();
    server.fault = () => undefined;
    await offline.sync();
    expect(server.writes()).toHaveLength(1);
    const [op] = await offline.pending();
    expect(op!.state).toBe('unknown');
    await offline.resolve(op!.id, 'discard');
    await offline.sync();
    expect((await C.query()).entities.map((c) => c.values.name)).toEqual(['Acme', 'Twice?']);
  });
  it('recognises an update and a delete that did arrive', async () => {
    const { server, offline, E } = await setup();
    await offline.sync();
    server.fault = (r) => (/\$method=(update|delete)/.test(r.path) ? 'after' : undefined);
    await E.update('1', { salary: 11 });
    await offline.sync();
    server.fault = () => undefined;
    server.log = [];
    expect(await offline.sync()).toMatchObject({ pushed: 1, conflicts: 0 });
    expect(server.writes()).toEqual([]);
    server.fault = (r) => (/\$method=(update|delete)/.test(r.path) ? 'after' : undefined);
    await E.delete('2');
    await offline.sync();
    server.fault = () => undefined;
    expect(await offline.sync()).toMatchObject({ pushed: 1, unknown: 0 });
    expect(server.rows('Employees')).toHaveLength(2);
  });
  it('leaves the queue untouched when the server cannot be reached', async () => {
    const { server, offline, client, C } = await setup();
    await offline.sync();
    await C.create({ name: 'Later' });
    server.fault = () => 'before';
    expect((await caught(offline.sync())).kind).toBe('network');
    expect((await offline.pending())[0]).toMatchObject({ state: 'pending', attempts: 0 });
    expect(client.state.status).toBe('offlineReady');
  });
  it('survives termination while sending', async () => {
    const path = file(), server = new MockServer(), secrets = secretsOf();
    server.seed('Employees', [{ ID: 1, lastName: 'N1', clientRef: 'c1' }]);
    const first = await setup({ server, secrets, store: new SqliteStore(nodeSqliteDriver(path)) });
    await first.offline.sync();
    await first.E.create({ lastName: 'Crash' });
    // The request arrives, but the process dies before the answer: nothing after this point is stored.
    let hang!: () => void;
    const arrived = new Promise<void>((r) => { hang = r; });
    server.fault = (r) => { if (r.path.includes('$method=update')) { hang(); server.delayMs = 60_000; } return undefined; };
    const real = server.transport.send.bind(server.transport);
    let dead = false;
    (server.transport as any).send = async (r: any) => { const a = await real(r); if (r.url.includes('update')) { dead = true; hang(); return new Promise(() => undefined); } return a; };
    server.fault = () => undefined;
    void first.offline.sync().catch(() => undefined);
    await arrived;
    expect(dead).toBe(true);
    (server.transport as any).send = real;
    const second = await setup({ server, secrets, store: new SqliteStore(nodeSqliteDriver(path)), login: false });
    await second.client.connect();
    expect((await second.offline.pending())[0]!.state).toBe('sending');
    await second.offline.sync();
    expect(server.rows('Employees').filter((r) => r['lastName'] === 'Crash')).toHaveLength(1);
    expect(await second.offline.pending()).toEqual([]);
  });
  it('starts offline with the data of the last session', async () => {
    const path = file(), server = new MockServer(), secrets = secretsOf();
    server.seed('Employees', [{ ID: 1, lastName: 'N1' }]);
    const first = await setup({ server, secrets, store: new SqliteStore(nodeSqliteDriver(path)) });
    await first.offline.sync();
    server.fault = () => 'before';
    const second = await setup({ server, secrets, store: new SqliteStore(nodeSqliteDriver(path)), login: false });
    await second.client.connect();
    expect(second.client.state).toMatchObject({ status: 'offlineReady', userInfo: { userId: 'u1' } });
    expect((await second.E.get('1')).values.lastName).toBe('N1');
    await second.E.create({ lastName: 'Offline' });
    server.fault = () => undefined;
    expect(await second.offline.sync()).toMatchObject({ pushed: 1 });
    // Someone who never logged in here gets no local data.
    server.fault = () => 'before';
    const stranger = await setup({ server, secrets: secretsOf(), store: new SqliteStore(nodeSqliteDriver(path)), login: false });
    expect((await caught(stranger.client.connect())).kind).toBe('network');
  });
});

describe('conflicts', () => {
  const edit = async (conflict: any, local: any, remote: any) => {
    const s = await setup({ scopes: { Employees: { mode: 'mirror', conflict } } });
    await s.offline.sync();
    await s.E.update('1', local);
    s.server.write('Employees', '1', remote);
    const report = await s.offline.sync();
    return { server: s.server, offline: s.offline, E: s.E, report, row: () => s.server.rows('Employees')[0]! };
  };
  it('merges changes of different attributes', async () => {
    const { report, row } = await edit('manual', { lastName: 'Mine' }, { salary: 77 });
    expect(report).toMatchObject({ pushed: 1, conflicts: 0 });
    expect(row()).toMatchObject({ lastName: 'Mine', salary: 77 });
  });
  it('accepts the same change made on both sides', async () => {
    const { report } = await edit('manual', { lastName: 'Same' }, { lastName: 'Same' });
    expect(report).toMatchObject({ conflicts: 0 });
  });
  it('reports the same attribute changed twice and lets the user decide', async () => {
    const { report, row, offline, E } = await edit('manual', { lastName: 'Mine', firstName: 'F' }, { lastName: 'Theirs' });
    expect(report).toMatchObject({ pushed: 0, conflicts: 1 });
    expect(row()['lastName']).toBe('Theirs');
    const [op] = await offline.conflicts();
    expect(op!.conflict).toMatchObject({ attributes: ['lastName'], base: { lastName: 'N1' }, local: { lastName: 'Mine' }, server: { lastName: 'Theirs' }, baseStamp: 1, serverStamp: 2 });
    expect(await E.get('1')).toMatchObject({ conflict: true, values: { lastName: 'Mine' } });
    await offline.resolve(op!.id, 'local');
    expect(await offline.sync()).toMatchObject({ pushed: 1, conflicts: 0 });
    expect(row()).toMatchObject({ lastName: 'Mine', firstName: 'F' });
  });
  it('can take the server version or a merged value', async () => {
    const one = await edit('manual', { lastName: 'Mine' }, { lastName: 'Theirs' });
    await one.offline.resolve((await one.offline.conflicts())[0]!.id, 'server');
    expect((await one.E.get('1')).values.lastName).toBe('Theirs');
    const two = await edit('manual', { lastName: 'Mine' }, { lastName: 'Theirs' });
    await two.offline.resolve((await two.offline.conflicts())[0]!.id, { values: { lastName: 'Both' } });
    await two.offline.sync();
    expect(two.row()['lastName']).toBe('Both');
  });
  it('applies policies', async () => {
    const both = [{ lastName: 'Mine', salary: 1 }, { lastName: 'Theirs' }] as const;
    expect((await edit('client-wins', ...both)).row()).toMatchObject({ lastName: 'Mine', salary: 1 });
    const server = await edit('server-wins', ...both);
    expect(server.row()).toMatchObject({ lastName: 'Theirs', salary: 1 });
    expect((await server.E.get('1')).values.lastName).toBe('Theirs');
    expect((await edit((c: any) => ({ lastName: `${c.local.lastName}+${c.server.lastName}` }), ...both)).row()['lastName']).toBe('Mine+Theirs');
    expect((await edit(() => undefined, ...both)).report.conflicts).toBe(1);
  });
  it('reports a record deleted on the server and can create it again', async () => {
    const s = await setup();
    await s.offline.sync();
    await s.E.update('1', { lastName: 'Mine' });
    s.server.remove('Employees', '1');
    expect(await s.offline.sync()).toMatchObject({ conflicts: 1 });
    const [op] = await s.offline.conflicts();
    expect(op!.conflict!.server).toBeNull();
    await s.offline.resolve(op!.id, 'local');
    await s.offline.sync();
    expect(s.server.rows('Employees').map((r) => r['lastName'])).toContain('Mine');
  });
  it('does not delete a record that somebody changed', async () => {
    const s = await setup();
    await s.offline.sync();
    await s.E.delete('1');
    s.server.write('Employees', '1', { lastName: 'Theirs' });
    expect(await s.offline.sync()).toMatchObject({ conflicts: 1 });
    expect(s.server.rows('Employees')).toHaveLength(3);
    await s.offline.resolve((await s.offline.conflicts())[0]!.id, 'local');
    await s.offline.sync();
    expect(s.server.rows('Employees')).toHaveLength(2);
  });
});

describe('pull strategies', () => {
  const change = (server: MockServer) => { server.write('Employees', '1', { lastName: 'Edited' }); server.remove('Employees', '2'); server.write('Employees', '9', { lastName: 'Added' }); };
  const names = async (E: any) => (await E.query()).entities.map((e: any) => e.values.lastName);
  it.each([['full', false], ['stamp', false], ['changes', true], ['auto', true], ['auto', false]] as const)('%s (companion: %s)', async (strategy, companion) => {
    const server = new MockServer({ companion });
    server.seed('Employees', [1, 2, 3].map((ID) => ({ ID, lastName: `N${ID}` })));
    const s = await setup({ server, scopes: { Employees: { mode: 'snapshot', strategy } } });
    await s.offline.sync();
    change(server);
    const report = await s.offline.sync();
    expect(await names(s.E)).toEqual(['Edited', 'N3', 'Added']);
    expect(report.pulled['Employees']!.strategy).toBe(strategy === 'auto' ? (companion ? 'changes' : 'stamp') : strategy);
    expect(report.pulled['Employees']!.removed).toBe(1);
  });
  it('pages the change feed and reloads after a reset or a new data file', async () => {
    const server = new MockServer({ companion: true });
    const s = await setup({ server, scopes: { Employees: { mode: 'snapshot' } } });
    await s.offline.sync();
    server.seed('Employees', Array.from({ length: 450 }, (_, i) => ({ ID: i + 1, lastName: `N${i + 1}` })));
    expect((await s.offline.sync()).pulled['Employees']).toEqual({ strategy: 'changes', updated: 450, removed: 0 });
    server.remove('Employees', '5'); server.floor = server.feed.length + 5;
    expect((await s.offline.sync()).pulled['Employees']).toMatchObject({ strategy: 'stamp', removed: 1 });
    server.floor = 0; server.epoch = 'E2';
    expect((await s.offline.sync()).pulled['Employees']!.strategy).toBe('stamp');
  });
  it('removes rows that leave the filter', async () => {
    const server = new MockServer({ companion: true });
    server.seed('Employees', [1, 2].map((ID) => ({ ID, companyID: 1 })));
    const s = await setup({ server, scopes: { Employees: { mode: 'snapshot', filter: 'companyID = :1', params: () => [1] } } });
    await s.offline.sync();
    server.write('Employees', '1', { companyID: 2 });
    await s.offline.sync();
    expect((await s.E.query()).entities.map((e) => e.key)).toEqual(['2']);
  });
  it('refuses the change log for a class that the companion does not cover', async () => {
    const server = new MockServer({ companion: true });
    server.covered = [];
    const s = await setup({ server, scopes: { Employees: { mode: 'snapshot', strategy: 'changes' } } });
    expect((await caught(s.offline.sync())).reason).toBe('changesNotCovered');
  });
  it('keeps unsent changes visible while new server data arrives', async () => {
    const s = await setup();
    await s.offline.sync();
    await s.E.update('1', { salary: -5 });
    s.server.write('Employees', '1', { firstName: 'Remote' });
    await s.offline.sync();
    expect((await s.E.get('1')).values).toMatchObject({ salary: -5, firstName: 'Remote' });
  });
  it('blocks after a structural change until it is accepted', async () => {
    const s = await setup();
    await s.offline.sync();
    s.server.catalog['dataClasses'].find((c: any) => c.name === 'Payslips').attributes.push({ name: 'x', kind: 'storage', type: 'string' });
    await s.offline.sync();
    s.server.catalog['dataClasses'].find((c: any) => c.name === 'Employees').attributes.push({ name: 'x', kind: 'storage', type: 'string' });
    await s.E.update('1', { salary: 3 });
    expect((await caught(s.offline.sync())).kind).toBe('catalogChanged');
    expect(s.server.writes()).toEqual([]);
    await s.offline.acceptCatalog();
    expect((await s.offline.sync()).pulled['Employees']!.strategy).toBe('full');
  });
});

describe('modes', () => {
  it('serves a cache while fresh and stale data only offline', async () => {
    const s = await setup({ scopes: { Employees: { mode: 'cache', ttlMs: 30 } } });
    await s.E.get('1'); await s.E.fetch({ top: 2 });
    s.server.log = [];
    await s.E.get('1'); await s.E.fetch({ top: 2 });
    expect(s.server.log).toEqual([]);
    await new Promise((r) => setTimeout(r, 35));
    s.server.write('Employees', '1', { lastName: 'Newer' });
    s.network.set(false);
    expect(await s.E.get('1')).toMatchObject({ stale: true, values: { lastName: 'N1' } });
    expect((await caught(s.E.get('3'))).kind).toBe('offline');
    s.network.set(true);
    expect((await s.E.get('1')).values.lastName).toBe('Newer');
  });
  it('refuses what the mode does not allow', async () => {
    const s = await setup({ scopes: { Employees: { mode: 'snapshot' }, Companies: { mode: 'none' } } });
    await s.offline.sync();
    expect((await caught(s.E.update('1', {}))).reason).toBe('readOnly');
    expect((await caught(s.C.get('1'))).reason).toBe('onlineOnly');
    expect(() => s.offline.dataclass('Payslips')).toThrow(/No offline scope/);
  });
});

describe('actions', () => {
  const actions = [
    { name: 'giveRaise', dataClass: 'Employees', queueable: true, via: 'companion' as const, parameters: [{ name: 'clientRef', required: true }, { name: 'amount' }] },
    { name: 'payNow', queueable: false, parameters: [{ name: 'amount' }] },
  ];
  it('queues only declared actions and runs them once', async () => {
    const server = new MockServer({ companion: true });
    server.seed('Employees', [{ ID: 1, lastName: 'A' }]);
    const s = await setup({ server, scopes: { Employees: { mode: 'mirror' } }, options: { actions } });
    await s.offline.sync();
    s.network.set(false);
    expect((await caught(s.offline.runAction('payNow', { amount: 1 }))).reason).toBe('onlineOnly');
    await expect(s.offline.runAction('other')).rejects.toThrow(/not declared/);
    await expect(s.offline.runAction('giveRaise', {})).rejects.toThrow(/clientRef/);
    await s.E.update('1', { lastName: 'B' });
    await s.offline.runAction('giveRaise', { clientRef: 'x', amount: 5 });
    await s.E.update('1', { lastName: 'C' });
    expect((await s.offline.pending()).map((o) => o.kind)).toEqual(['update', 'action', 'update']);
    s.network.set(true);
    let lost = false;
    server.fault = (r) => (!lost && r.path.includes('runAction') ? ((lost = true), 'after') : undefined);
    server.log = [];
    await s.offline.sync(); await s.offline.sync();
    expect(server.actionRuns).toBe(1);
    expect(server.log.filter((l) => /update|runAction/.test(l.path)).map((l) => l.body.lastName ?? 'action')).toEqual(['B', 'action', 'action', 'C']);
  });
  it('does not repeat an action that is not idempotent', async () => {
    const s = await setup({ options: { actions: [{ name: 'echo', queueable: true, parameters: [], runWhen: 'after-pending' }] } });
    await s.offline.sync();
    s.network.set(false); await s.offline.runAction('echo'); s.network.set(true);
    s.server.fault = (r) => (r.path === '$catalog/echo' ? 'after' : undefined);
    await s.offline.sync(); await s.offline.sync();
    expect(s.server.log.filter((l) => l.path === '$catalog/echo')).toHaveLength(1);
    expect((await s.offline.pending())[0]!.state).toBe('unknown');
  });
});

describe('identity', () => {
  it('refuses logout with unsent changes and wipes on request', async () => {
    const s = await setup();
    await s.offline.sync();
    await s.E.update('1', { salary: 2 });
    expect((await caught(s.client.auth.logout())).reason).toBe('pendingChanges');
    expect(s.client.state.status).toBe('ready');
    expect((await s.offline.exportPending()).operations).toHaveLength(1);
    await s.client.auth.logout({ discardPending: true });
    await s.client.auth.login({ name: 'u1', password: 'p' });
    expect([(await s.E.query()).count, await s.offline.pending()]).toEqual([0, []]);
  });
  it('never shows the data of another user', async () => {
    const s = await setup({ options: { onLogout: 'keep' } });
    await s.offline.sync();
    await s.client.auth.logout();
    expect((await caught(s.E.query())).reason).toBe('noIdentity');
    await s.client.auth.login({ name: 'u2', password: 'p' });
    expect((await s.E.query()).count).toBe(0);
    await s.client.auth.logout();
    await s.client.auth.login({ name: 'u1', password: 'p' });
    expect((await s.E.query()).count).toBe(3);
  });
  it('checks unsent changes before a user switch as well', async () => {
    const s = await setup();
    await s.offline.sync();
    await s.E.delete('1');
    expect((await caught(s.client.auth.login({ name: 'u2', password: 'p' }))).reason).toBe('pendingChanges');
    expect(s.client.auth.identity).toBe('u1');
  });
});

it('shares one synchronization between callers', async () => {
  const s = await setup();
  s.server.delayMs = 3;
  await s.E.create({ lastName: 'One' });
  await Promise.all([s.offline.push(), s.offline.push(), s.offline.push()]);
  expect(s.server.writes()).toHaveLength(1);
});

it('uploads attached media when the change is sent', async () => {
  const s = await setup({ options: { blobs: new MemoryBlobStore() } });
  await s.offline.sync();
  await s.E.attachMedia('1', 'photo', new Uint8Array([1, 2, 3]), { contentType: 'image/png' });
  expect((await s.E.media('1', 'photo'))!.bytes).toEqual(new Uint8Array([1, 2, 3]));
  let uploaded: Uint8Array | undefined;
  const real = s.server.transport.send.bind(s.server.transport);
  (s.server.transport as any).send = async (r: any) => (r.url.includes('$upload') ? ((uploaded = r.body), { status: 200, headers: {}, data: '{"ID":"UP1"}' }) : real(r));
  await s.offline.sync();
  expect(uploaded).toEqual(new Uint8Array([1, 2, 3]));
  expect(s.server.rows('Employees')[0]!['photo']).toEqual({ ID: 'UP1' });
});

describe('automatic synchronization', () => {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  it('downloads after login and sends changes shortly after they are made', async () => {
    const s = await setup({ options: { autoSync: true } });
    await wait(30);
    expect((await s.E.query()).count).toBe(3);
    await s.E.update('1', { salary: 1 });
    await s.E.update('1', { salary: 2 });
    await wait(400);
    expect(s.server.writes()).toHaveLength(1);
    expect(s.server.rows('Employees')[0]!['salary']).toBe(2);
    s.network.set(false);
    await s.E.update('1', { salary: 3 });
    await wait(400);
    expect(s.server.writes()).toHaveLength(1);
    s.network.set(true);
    await wait(50);
    expect([s.server.rows('Employees')[0]!['salary'], await s.offline.pending()]).toEqual([3, []]);
  });
  it('downloads after a restored session', async () => {
    const secrets = secretsOf();
    const first = await setup({ secrets });
    const next = await setup({ server: first.server, secrets, login: false, options: { autoSync: true } });
    await next.client.connect();
    await wait(30);
    expect((await next.E.query()).count).toBe(3);
  });
  it('does not repeat a rejected change by itself', async () => {
    const s = await setup({ options: { autoSync: true } });
    await wait(30);
    await s.E.update('1', { salary: -1 });
    await wait(800);
    expect(s.server.log.filter((l) => l.path.includes('$method=update'))).toHaveLength(1);
    await s.offline.close();
  });
});
