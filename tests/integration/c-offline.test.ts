import { FetchTransport, type HttpRequest } from '@miyako/four-d';
import { createOfflineClient, ManualConnectivity, SqliteStore, type OfflineProfile } from '@miyako/four-d-offline';
import { nodeSqliteDriver } from '@miyako/four-d-offline/node';
import { afterAll, describe, expect, it } from 'vitest';
import { credentials, liveClient } from '../support/live';

let lose: ((r: HttpRequest) => boolean) | undefined;
const real = new FetchTransport({ cookieMode: 'manual' });
const transport = { cookieMode: 'manual' as const, send: async (r: HttpRequest): Promise<any> => { const a = await real.send(r); if (lose?.(r)) { lose = undefined; throw new Error('answer lost'); } return a; } };
const mobile = liveClient('main', { transport });
const office = liveClient('second');
const network = new ManualConnectivity(true);
const scopes: OfflineProfile = {
  Employees: { mode: 'mirror', filter: 'companyID = :1', params: (u) => [Number(u?.['companyID'])], idempotencyAttribute: 'clientRef' },
  Companies: { mode: 'snapshot', strategy: 'stamp' },
  商品: { mode: 'mirror', idempotencyAttribute: 'コード' },
};
const offline = createOfflineClient({
  client: mobile, store: new SqliteStore(nodeSqliteDriver(':memory:')), connectivity: network, scopes, autoSync: false,
  actions: [{ name: 'giveRaise', dataClass: 'Employees', queueable: true, via: 'companion', parameters: [{ name: 'clientRef' }, { name: 'amount' }] }],
});
const E = offline.dataclass<any>('Employees');
const O = office.dataclass<any>('Employees');

describe('offline mirror on a real 4D Server', () => {
  afterAll(async () => { await O.deleteWhere('clientRef # null and not(clientRef = :1)', ['seed-@']); await mobile.auth.logout({ discardPending: true }); await office.auth.logout(); });

  it('downloads the scope of the user', async () => {
    await mobile.auth.login(credentials('staff'));
    await office.auth.login(credentials('admin'));
    const report = await offline.sync();
    expect(report.pulled).toMatchObject({ Employees: { strategy: 'full', updated: 4 }, 商品: { updated: 5 } });
    expect((await E.query({ orderBy: 'lastName' })).count).toBe(4);
  });
  it('synchronizes work done offline', async () => {
    network.set(false);
    const e = await E.create({ firstName: 'Off', lastName: 'Line', salary: 100, companyID: 1 });
    await E.update(e.key, { salary: 200, birthDate: '1990-05-06' });
    await offline.runAction('giveRaise', { clientRef: e.values.clientRef, amount: 5 });
    await offline.dataclass<any>('商品').update("C(4),'5", { 価格: 42 });
    network.set(true);
    expect(await offline.sync()).toMatchObject({ pushed: 3, failed: 0, conflicts: 0, unknown: 0, waiting: 0 });
    const saved = await O.where('clientRef = :1', [e.values.clientRef]).first();
    expect([saved!.get('salary'), saved!.get('birthDate')]).toEqual([205, '1990-05-06']);
    expect((await E.get(e.key)).values).toMatchObject({ salary: 205, fullName: 'Off Line' });
    expect((await office.dataclass<any>('商品').get("C(4),'5")).get('価格')).toBe(42);
  });
  it('receives inserts, updates, deletes and scope changes from the change log', async () => {
    const created = await O.create({ lastName: 'Office', clientRef: 'live-office', companyID: 1 });
    expect((await offline.sync()).pulled['Employees']).toEqual({ strategy: 'changes', updated: 1, removed: 0 });
    await created.set('lastName', 'Moved').set('companyID', 2).save();
    expect((await offline.sync()).pulled['Employees']).toEqual({ strategy: 'changes', updated: 0, removed: 1 });
    await created.set('companyID', 1).save();
    await offline.sync();
    expect((await E.get(created.key!)).values.lastName).toBe('Moved');
    await created.delete();
    expect((await offline.sync()).pulled['Employees']!.removed).toBe(1);
  });
  it('creates once although the answer was lost', async () => {
    const e = await E.create({ lastName: 'Lost', companyID: 1 });
    lose = (r) => r.url.includes('Employees?$method=update');
    expect(await offline.sync()).toMatchObject({ unknown: 1 });
    expect(await offline.sync()).toMatchObject({ pushed: 1, unknown: 0 });
    expect(await O.where('clientRef = :1', [e.values.clientRef]).count()).toBe(1);
    await E.delete(e.key);
    await offline.sync();
    expect(await O.where('clientRef = :1', [e.values.clientRef]).count()).toBe(0);
  });
  it('merges separate attributes and reports a real conflict', async () => {
    await E.update('4', { firstName: 'Mobile' });
    await (await O.get(4)).set('salary', 45001).save();
    expect(await offline.sync()).toMatchObject({ pushed: 1, conflicts: 0 });
    expect((await O.get(4)).values()).toMatchObject({ firstName: 'Mobile', salary: 45001 });
    await E.update('4', { firstName: 'Mobile 2' });
    await (await O.get(4)).set('firstName', 'Office 2').save();
    expect(await offline.sync()).toMatchObject({ conflicts: 1 });
    const [op] = await offline.conflicts();
    expect(op!.conflict).toMatchObject({ attributes: ['firstName'], server: { firstName: 'Office 2' } });
    await offline.resolve(op!.id, 'local');
    expect(await offline.sync()).toMatchObject({ pushed: 1, conflicts: 0 });
    expect((await O.get(4)).get('firstName')).toBe('Mobile 2');
  });
  it('keeps a change that the server rejects', async () => {
    await E.update('4', { salary: -1 });
    expect(await offline.sync()).toMatchObject({ failed: 1 });
    expect((await offline.pending())[0]!.error!.codes).toContain(4001);
    expect((await mobile.auth.logout().catch((e) => e)).reason).toBe('pendingChanges');
    await offline.resolve((await offline.pending())[0]!.id, 'discard');
    expect((await E.get('4')).values.salary).toBe(45001);
  });
});
