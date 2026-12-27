import { FourDError, type FourDClient } from '@miyako/four-d';
import { expect } from 'vitest';
import { photo } from '../support/live';

export interface Scenario { id: string; feature: string; run(db: FourDClient): Promise<void> }
const failure = async (work: Promise<unknown>): Promise<FourDError> => {
  try { await work; } catch (error) { if (error instanceof FourDError) return error; throw error; }
  throw new Error('expected a failure');
};
const E = (db: FourDClient) => db.dataclass<any>('Employees');

/**
 * Every scenario runs twice: against 4D Server, where its traffic is recorded, and offline against the
 * recording. Both runs make the same assertions. Scenarios clean up after themselves.
 */
export const scenarios: Scenario[] = [
  { id: 'info', feature: 'Session information', run: async (db) => { expect(await db.rest.json<any>(db.rest.uri.info())).toHaveProperty('privileges'); } },
  { id: 'catalog-dataclass', feature: 'Catalog subresource', run: async (db) => { expect(JSON.stringify(await db.ds.catalogOf('Employees'))).toContain('"name":"Employees"'); } },
  { id: 'entity-get', feature: 'Entity by key', run: async (db) => {
    const e = await E(db).get(1);
    expect([e.key, e.get('lastName'), e.get('birthDate'), e.get('employerName'), e.get('fullName')]).toEqual(['1', 'Lovelace', '1960-01-10', 'Acme', 'Ada Lovelace']);
    expect(e.stamp).toBeTypeOf('number');
  } },
  { id: 'entity-projection', feature: 'Attribute projection', run: async (db) => { const e = await E(db).get(4, ['lastName']); expect([e.loaded, e.stamp]).toEqual([['lastName'], expect.any(Number)]); } },
  { id: 'entity-missing', feature: 'Missing entity', run: async (db) => { expect(await failure(E(db).get(9999))).toMatchObject({ kind: 'notFound', reason: 'entity' }); } },
  { id: 'query', feature: '$filter, $params, $orderby, $skip, $top', run: async (db) => {
    const page = await E(db).query({ filter: 'companyID = :c and ID > :i', params: { c: 1, i: 1 }, orderBy: 'ID desc', skip: 1, top: 2, attributes: ['ID', 'lastName'] }).fetch();
    expect([page.count, page.first, page.length, page.hasMore]).toEqual([3, 1, 2, false]);
  } },
  { id: 'query-params', feature: '$params with quotes, backslash, Unicode and arrays', run: async (db) => {
    const text = `O'Neil "x" \\ 日本語 & +%20#?`;
    const e = await E(db).create({ lastName: text, clientRef: 'fixture-params' });
    expect((await E(db).where('lastName === :1', [text]).fetch()).at(0)?.key).toBe(e.key);
    expect(await E(db).where('ID in :1', [[1, 2, 3]]).count()).toBe(3);
    expect(await E(db).where('birthDate = :1', ['1960-01-10']).count()).toBe(1);
    await e.delete();
  } },
  { id: 'query-null', feature: 'Null needs a literal', run: async (db) => { expect(await E(db).where('managerID = null').count()).toBeGreaterThan(0); } },
  { id: 'query-empty', feature: 'Empty result', run: async (db) => { const p = await E(db).where('ID < 0').fetch(); expect([p.count, p.length, await E(db).where('ID < 0').first()]).toEqual([0, 0, null]); } },
  { id: 'query-invalid', feature: 'Unknown attribute in a filter', run: async (db) => { expect(await failure(E(db).where('nope = 1').fetch())).toMatchObject({ kind: 'server', code: 1500 }); } },
  { id: 'dataclass-unknown', feature: 'Unknown dataclass', run: async (db) => { expect(await failure(db.dataclass('Nope').query().fetch())).toMatchObject({ kind: 'notFound', code: 1800 }); } },
  { id: 'distinct', feature: '$distinct', run: async (db) => { expect(await E(db).query().distinct('companyID')).toEqual([1, 2, 3]); } },
  { id: 'compute', feature: '$compute', run: async (db) => {
    const s = await E(db).where('companyID = 2').statistics('salary');
    expect(s.sum / s.count).toBeCloseTo(s.average);
    expect(await E(db).compute('salary', 'max', { filter: 'companyID = 2' })).toBe(s.max);
  } },
  { id: 'compute-empty', feature: '$compute without matches', run: async (db) => { expect(await E(db).where('companyID = 99').compute('salary', 'count')).toBe(0); } },
  { id: 'as-array', feature: '$asArray', run: async (db) => { expect(await db.dataclass('Companies').query({ attributes: ['ID', 'name'], top: 1 }).rows()).toMatchObject([{ name: 'Acme' }]); } },
  { id: 'expand', feature: '$expand', run: async (db) => { expect(((await E(db).query({ top: 1, expand: ['employer'] }).fetch()).at(0)!.relation('employer').value as any).get('name')).toBe('Acme'); } },
  { id: 'relation-one', feature: 'Deferred N->1 relation', run: async (db) => { const r = (await E(db).get(4)).relation('employer'); expect([r.isLoaded, r.key, ((await r.load()) as any).get('name')]).toEqual([false, '1', 'Acme']); } },
  { id: 'relation-many', feature: 'Deferred 1->N relation', run: async (db) => { const s = await (await db.dataclass('Companies').get(1)).relation('staff').load({ attributes: ['lastName'] }) as any; expect([s.count, s.length]).toEqual([4, 4]); } },
  { id: 'create-update-delete', feature: '$method=update and $method=delete', run: async (db) => {
    const e = await E(db).create({ firstName: 'Fix', lastName: 'Ture', clientRef: 'fixture-crud', birthDate: new Date(2001, 1, 3), salary: 10, employer: await db.dataclass('Companies').get(1) });
    // 4D reuses the slot of a deleted record and goes on counting its stamp, so a new one need not start at 1.
    const first = e.stamp!;
    expect([e.get('birthDate'), e.get('companyID')]).toEqual(['2001-02-03', 1]);
    e.set('salary', null); e.set('employer', null);
    await e.save();
    expect([e.stamp, e.get('salary'), e.get('employer'), e.state]).toEqual([first + 1, null, null, 'clean']);
    await e.delete();
    expect(await failure(E(db).delete(e.key!))).toMatchObject({ kind: 'notFound' });
  } },
  { id: 'stale-stamp', feature: 'Optimistic concurrency', run: async (db) => {
    const mine = await E(db).create({ lastName: 'Stamp', clientRef: 'fixture-stamp' });
    const theirs = await E(db).get(mine.key!);
    await theirs.set('firstName', 'First').save();
    expect(await failure(mine.set('firstName', 'Second').save())).toMatchObject({ kind: 'conflict', reason: 'staleStamp', code: 1263 });
    expect(await failure(mine.delete())).toMatchObject({ kind: 'conflict' });
    await theirs.delete();
  } },
  { id: 'validation', feature: 'validateSave event', run: async (db) => { expect(await failure(E(db).create({ lastName: 'No', clientRef: 'fixture-valid', salary: -1 }))).toMatchObject({ kind: 'rejected', code: 4001 }); } },
  { id: 'batch-atomic', feature: 'Array update with $atomic', run: async (db) => {
    const C = db.dataclass<any>('Companies');
    expect(await C.save([{ name: 'Fixture A' }, { name: 'Fixture B' }])).toMatchObject({ saved: 2 });
    const stale = { __KEY: '1', __STAMP: 9999, name: 'never' };
    expect((await failure(C.save([{ name: 'Fixture C' }, stale]))).kind).toBe('conflict');
    expect(await C.where('name = :1', ['Fixture@']).count()).toBe(2);
    await C.deleteWhere('name = :1', ['Fixture@']);
    expect(await C.where('name = :1', ['Fixture@']).count()).toBe(0);
  } },
  { id: 'entity-set', feature: 'Entity set: create, page, release', run: async (db) => {
    const keys: string[] = [];
    for await (const page of E(db).query({ orderBy: 'ID asc' }).select('lastName').pages(5)) keys.push(...page.entities.map((e: any) => e.key));
    expect(keys.slice(0, 12)).toEqual(Array.from({ length: 12 }, (_, i) => String(i + 1)));
  } },
  { id: 'entity-set-release', feature: 'POST /rest/$entityset/$release, then recreation', run: async (db) => {
    const set = await E(db).where('ID < 5').toEntitySet();
    const { id } = set;
    await db.rest.json(db.rest.uri.releaseEntitySets(), { method: 'POST', body: [id] });
    expect((await set.page(0, 2)).length).toBe(2);
    expect(set.id).not.toBe(id);
    await set.release();
    expect(await failure(db.rest.json(db.rest.uri.dataClass('Employees', { entitySet: set.id })))).toMatchObject({ kind: 'notFound', reason: 'entitySet' });
  } },
  { id: 'entity-set-release-documented-path', feature: 'Documented release path with a dataclass name', run: async (db) => {
    const set = await E(db).query().toEntitySet();
    expect(await failure(db.rest.json(`${db.rest.uri.root}/Employees/$entityset/$release`, { method: 'POST', body: [set.id] }))).toMatchObject({ httpStatus: 404, code: 1802 });
    expect((await set.page(0, 1)).length).toBe(1);
    await set.release();
  } },
  { id: 'entity-set-combine', feature: '$logicOperator', run: async (db) => {
    await E(db).where('ID < 5').withEntitySet(async (a: any) => E(db).where('ID < 3').withEntitySet(async (b: any) => {
      for (const [operator, count] of [['AND', 2], ['OR', 4], ['EXCEPT', 2]] as const) { const c = await a.combine(b, operator); expect(c.count).toBe(count); await c.release(); }
    }));
  } },
  { id: 'function-datastore', feature: 'Datastore function', run: async (db) => { expect(await db.call('getDashboardStatistics', [2026])).toMatchObject({ year: 2026 }); } },
  { id: 'function-get', feature: 'Function over HTTP GET', run: async (db) => {
    expect(await db.call('ping', ["it's"], { get: true })).toBeDefined();
    expect(await failure(db.call('whoami', [], { get: true }))).toMatchObject({ code: 1829 });
  } },
  { id: 'function-dataclass', feature: 'Dataclass function: selection, entity, null', run: async (db) => {
    expect((await E(db).call<any>('getByCompany', [1])).count).toBe(4);
    expect((await E(db).call<any>('findByRef', ['seed-2'])).key).toBe('2');
    expect(await E(db).call('findByRef', ['none'])).toBeNull();
  } },
  { id: 'function-entity', feature: 'Entity function and entity argument', run: async (db) => { const e = await E(db).get(1); expect(await e.call('greet', ['Hi'])).toBe('Hi, Ada Lovelace'); expect(await E(db).call('describe', [e])).toBe('Lovelace'); } },
  { id: 'function-selection', feature: 'Selection function on a query, on a set and as argument', run: async (db) => {
    const total = await E(db).where('ID < 5').call('totalSalary');
    await E(db).where('ID < 5').withEntitySet(async (s: any) => { expect([await s.call('totalSalary'), await E(db).call('sumSalaries', [s])]).toEqual([total, total]); });
  } },
  { id: 'function-error', feature: 'Error thrown by a function', run: async (db) => { expect(await failure(db.call('failOnPurpose'))).toMatchObject({ kind: 'server', httpStatus: 500 }); } },
  { id: 'singleton', feature: 'Singleton function', run: async (db) => { expect(await db.singleton('Billing').call('issueInvoice', [7])).toBeDefined(); expect((await failure(db.singleton('Nope').call('x'))).code).toBe(1654); } },
  { id: 'unicode-keys', feature: 'Unicode dataclass and reserved characters in keys', run: async (db) => {
    const P = db.dataclass<any>('商品');
    for (const key of ['A-1', 'B 2/3', "C(4),'5", '商品-6', 'D,7']) expect((await P.get(key)).key).toBe(key);
    const p = await P.create({ コード: 'x),y', 名称: 'n', 価格: 1 });
    await p.set('価格', 2).save();
    await p.delete();
    expect((await failure(P.get('x),y'))).kind).toBe('notFound');
  } },
  { id: 'media', feature: '$upload and media download', run: async (db) => {
    const picture = await db.media.uploadPicture(photo(), { contentType: 'image/png' });
    const blob = await db.media.uploadBlob(new Uint8Array([0, 255, 1]));
    const e = await E(db).create({ lastName: 'Media', clientRef: 'fixture-media', photo: picture, resume: blob });
    expect(await e.media('photo')!.load()).toEqual({ bytes: photo(), contentType: 'image/png' });
    expect((await e.media('resume')!.load())!.bytes).toEqual(new Uint8Array([0, 255, 1]));
    expect((await e.media('photo')!.load({ format: 'image/jpeg' }))!.contentType).toBe('image/jpeg');
    await e.set('photo', null).save();
    expect(e.media('photo')).toBeNull();
    await e.delete();
  } },
  { id: 'media-unknown-upload', feature: 'Unknown upload ID', run: async (db) => { expect(await failure(E(db).save({ lastName: 'Bogus', clientRef: 'fixture-bogus', photo: { ID: '0000' } as never }))).toMatchObject({ code: 1825 }); } },
];
