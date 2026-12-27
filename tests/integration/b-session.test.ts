import { createHash } from 'node:crypto';
import { CompanionClient, createFourD, forceLogin, FourDError, guestAuth, legacyDirectoryLogin, mobileAuth, FetchTransport } from '@miyako/four-d';
import { afterAll, describe, expect, it } from 'vitest';
import { credentials, emailOf, jar, LIVE_URL, liveClient, mailbox } from '../support/live';

const failure = async (work: Promise<unknown>): Promise<FourDError> => work.then(() => { throw new Error('expected a failure'); }, (e) => e as FourDError);

/** All suites use the slots "main" and "second", so the whole run occupies two seats at most. */
describe('sessions', () => {
  it('refuses wrong credentials and unknown users alike', async () => {
    const db = liveClient('second');
    const wrong = await failure(db.auth.login({ name: 'admin', password: 'wrong' }));
    const unknown = await failure(db.auth.login({ name: 'nobody', password: 'wrong' }));
    expect([wrong.reason, unknown.reason, wrong.message]).toEqual(['denied', 'denied', unknown.message]);
    // "@" is 4D's wildcard and must not match every login.
    expect((await failure(db.auth.login({ name: '@', password: credentials('admin').password }))).reason).toBe('denied');
    expect(db.state.status).toBe('denied');
  });
  it('gives a guest session no data', async () => {
    const db = createFourD({ baseUrl: LIVE_URL, transport: new FetchTransport({ cookieMode: 'manual' }), auth: forceLogin(), security: { allowInsecureLocalhost: true } });
    await db.connect();
    expect(db.state.status).toBe('guest');
    expect(await failure(db.dataclass('Employees').get(1))).toMatchObject({ kind: 'auth', reason: 'notLoggedIn' });
  });
  it('renews an expired session once for parallel requests and keeps the session afterwards', async () => {
    let logins = 0;
    const transport = new FetchTransport({ cookieMode: 'manual' });
    const counting = { cookieMode: 'manual' as const, send: (r: any) => { if (r.url.endsWith('/authentify')) logins++; return transport.send<any>(r); } };
    const db = liveClient('main', { transport: counting });
    await db.auth.login(credentials('admin'));
    await db.catalog();
    const real = await jar('main').getCookies(db.rest.uri.root);
    // A session that the server does not know, exactly like one that timed out.
    await jar('main').setCookies(db.rest.uri.root, [`${real[0]!.split('=')[0]}=00000000000000000000000000000000; Path=/`]);
    // The replacement login below must not cost a second seat, so the known cookie returns with it.
    const send = counting.send;
    counting.send = async (r: any) => { if (r.url.endsWith('/authentify')) r = { ...r, headers: { ...r.headers, Cookie: real[0] } }; return send(r); };
    const rows = await Promise.all([1, 2, 3, 4, 5].map((k) => db.dataclass('Employees').get(k)));
    expect(rows.map((e) => e.key)).toEqual(['1', '2', '3', '4', '5']);
    expect(logins).toBe(2);
    const again = liveClient('main');
    await again.connect();
    expect(again.state.status).toBe('ready');
  });
  it('enforces scope and privileges on the server', async () => {
    const db = liveClient('second');
    await db.auth.login(credentials('staff'));
    expect(await db.dataclass('Employees').query().count()).toBe(4);
    expect((await failure(db.dataclass('Employees').get(5))).kind).toBe('notFound');
    expect(await failure(db.dataclass('Payslips').query().fetch())).toMatchObject({ kind: 'auth', reason: 'forbidden' });
    // Would list the keys of deleted records of every company.
    expect(await failure(db.dataclass('__DeletedRecords').query().fetch())).toMatchObject({ kind: 'auth', reason: 'forbidden' });
    await db.auth.login(credentials('viewer'));
    expect(await failure(db.dataclass('Employees').create({ lastName: 'x' }))).toMatchObject({ kind: 'auth', reason: 'forbidden' });
  });
  it('gives the next user on the same session none of the previous rights', async () => {
    const db = liveClient('second');
    await db.auth.login(credentials('admin'));
    // Deliberately bypasses the SDK, which would end the session first: the server must be safe by itself.
    const login = (name: string) => db.rest.json<any>(db.rest.uri.catalog('authentify'), { method: 'POST', body: [credentials(name)], authenticated: false });
    expect((await login('viewer')).result.success).toBe(true);
    expect(await db.dataclass('Employees').query().count()).toBe(4);
    expect(await failure(db.dataclass('Payslips').query().fetch())).toMatchObject({ reason: 'forbidden' });
      });
  it('does not take the answer of $directory/login for a login in force-login mode', async () => {
    const db = createFourD({ baseUrl: LIVE_URL, transport: new FetchTransport({ cookieMode: 'manual' }), auth: legacyDirectoryLogin(), security: { allowInsecureLocalhost: true } });
    expect((await failure(db.auth.login({ name: 'admin', password: 'wrong' }))).reason).toBe('denied');
  });
  it('ends access at logout', async () => {
    const db = liveClient('second');
    await db.auth.login(credentials('staff'));
    await db.auth.logout();
    expect((await failure(db.dataclass('Employees').get(1))).kind).toBe('auth');
  });
});

describe('companion authentication', () => {
  const code = (email: string) => mailbox(createHash('sha256').update(email.toLowerCase()).digest('hex'));

  it('logs in with an e-mailed code, once', async () => {
    const db = liveClient('second', { auth: mobileAuth({ logoutFunction: 'logout' }) });
    const email = emailOf('viewer');
    expect((await db.auth.login({ email })).pendingVerify).toBe(true);
    expect(db.state.status).toBe('pendingVerify');
    expect((await failure(db.dataclass('Employees').get(1))).kind).toBe('auth');
    expect((await failure(db.auth.verify('not-it'))).reason).toBe('denied');
    const secret = code(email);
    await db.auth.verify(secret);
    expect(db.state).toMatchObject({ status: 'ready', userInfo: { login: 'viewer' } });
    await db.auth.logout();
    const replay = liveClient('second');
    expect((await failure(replay.auth.login({ kind: 'verify', email, code: secret }))).reason).toBe('denied');
  });
  it('does not reveal whether an address is known', async () => {
    const db = liveClient('second', { auth: mobileAuth() });
    const known = await db.auth.login({ email: emailOf('viewer') });
    const unknown = await db.auth.login({ email: 'nobody@example.test' });
    expect(unknown).toEqual(known);
  });
  it('gives a guest login the guest role only', async () => {
    const db = liveClient('second', { auth: guestAuth({ logoutFunction: 'logout' }) });
    await db.auth.login();
    expect(db.state.status).toBe('ready');
    expect(await failure(db.dataclass('Employees').query().fetch())).toMatchObject({ kind: 'auth' });
    await db.auth.logout();
  });
  it('locks a user after repeated failures', async () => {
    const db = liveClient('second');
    for (let i = 0; i < 5; i++) await failure(db.auth.login({ name: 'lockme', password: 'wrong' }));
    expect((await failure(db.auth.login(credentials('lockme')))).reason).toBe('denied');
  });
});

describe('companion authorization', () => {
  const db = liveClient('second');
  const companion = new CompanionClient(db);
  const as = (login: string) => db.auth.login(credentials(login));
  afterAll(async () => { await db.auth.logout(); });

  it('is closed to guests', async () => {
    const guest = createFourD({ baseUrl: LIVE_URL, transport: new FetchTransport({ cookieMode: 'manual' }), auth: forceLogin(), security: { allowInsecureLocalhost: true } });
    const c = new CompanionClient(guest);
    for (const call of [() => c.info(), () => c.changes(null), () => c.actions(), () => c.registerDevice({ deviceId: 'device-0000', pushToken: 't', platform: 'ios' }), () => c.unregisterDevice('device-0000'),
      () => c.runAction('action-0000', 'giveRaise'), () => guest.singleton('MobileCompanion').call('purgeChanges', [1])]) expect((await failure(call())).kind).toBe('auth');
  });
  it('protects a device registration from other users', async () => {
    await as('staff');
    expect(await companion.registerDevice({ deviceId: 'device-staff-1', pushToken: 'token-1', platform: 'ios', appId: 'field' })).toMatchObject({ success: true });
    expect(await companion.registerDevice({ deviceId: 'device-staff-1', pushToken: 'token-2', platform: 'ios' })).toMatchObject({ success: true });
    expect(await companion.registerDevice({ deviceId: 'x', pushToken: 'token', platform: 'ios' })).toMatchObject({ success: false });
    await as('other');
    expect(await companion.registerDevice({ deviceId: 'device-staff-1', pushToken: 'stolen', platform: 'ios' })).toMatchObject({ success: false });
    expect(await companion.unregisterDevice('device-staff-1')).toMatchObject({ success: false });
    await as('staff');
    expect(await companion.unregisterDevice('device-staff-1')).toMatchObject({ success: true });
  });
  it('runs an action once per ID and refuses unknown ones', async () => {
    await as('admin');
    const salary = async () => (await db.dataclass<any>('Employees').get(2)).get('salary') as number;
    const before = await salary();
    const id = 'action-live-0001';
    expect(await companion.runAction(id, 'giveRaise', { clientRef: 'seed-2', amount: 10 })).toMatchObject({ success: true, replayed: false });
    expect(await companion.runAction(id, 'giveRaise', { clientRef: 'seed-2', amount: 10 })).toMatchObject({ success: true, replayed: true });
    expect(await salary()).toBe(before + 10);
    expect(await companion.runAction(id, 'payNow', {})).toMatchObject({ success: false });
    expect(await companion.runAction('action-live-0002', 'dropEverything', {})).toMatchObject({ success: false });
    expect(await companion.runAction('action-live-0003', 'giveRaise', { clientRef: 'nobody', amount: 1 })).toMatchObject({ success: false });
  });
  it('applies the data scope of the user to actions', async () => {
    await as('staff');
    expect(await companion.runAction('action-live-0004', 'giveRaise', { clientRef: 'seed-5', amount: 1 })).toMatchObject({ success: false });
  });
  it('shows changes of visible records only', { timeout: 30_000 }, async () => {
    await as('admin');
    const E = db.dataclass<any>('Employees');
    const { cursor } = await companion.changes(null, { dataClasses: ['Employees'] });
    const own = await E.create({ lastName: 'Own', clientRef: 'live-own', companyID: 1 });
    const foreign = await E.create({ lastName: 'Foreign', clientRef: 'live-foreign', companyID: 2 });
    const slip = await db.dataclass<any>('Payslips').create({ amount: 1 });
    const keys = [own.key, foreign.key];
    await foreign.delete();
    // After a rolled-back write the feed holds newer changes back for up to 10 seconds, because the gap in
    // its numbering might belong to a transaction that is still running.
    const complete = async () => { const r = await companion.changes(cursor); return r.changes.some((c) => c.dataClass === 'Payslips') && r.changes.at(-1)?.operation === 'delete' ? r : null; };
    let all = await complete();
    for (let i = 0; !all && i < 24; i++) { await new Promise((r) => setTimeout(r, 500)); all = await complete(); }
    if (!all) throw new Error('the changes did not arrive');
    expect(all.changes.map((c) => c.stamp)).toEqual([...all.changes.map((c) => c.stamp)].sort((a, b) => a - b));
    expect(all.changes.some((c) => c.dataClass === 'Payslips')).toBe(true);
    // The first cursor may have been held back as well, so older changes can come before these three.
    expect(all.changes.filter((c) => c.dataClass === 'Employees').slice(-3).map((c) => [c.key, c.operation])).toEqual([[keys[0], 'create'], [keys[1], 'create'], [keys[1], 'delete']]);
    await as('staff');
    const mine = await companion.changes(cursor, { dataClasses: ['Employees', 'Payslips'] });
    expect(mine.changes.at(-1)).toMatchObject({ key: keys[0], operation: 'create' });
    expect(mine.changes.some((c) => c.dataClass === 'Payslips' || c.stamp === all.changes.at(-1)!.stamp)).toBe(false);
    expect(mine.covered).toEqual(['Employees']);
    expect(await failure(db.singleton('MobileCompanion').call('purgeChanges', [1]))).toMatchObject({ kind: 'auth', reason: 'forbidden' });
    await as('admin');
    await own.delete({ force: true });
    await slip.delete({ force: true });
  });
  it('pages, and asks for a reset when the cursor is too old or foreign', async () => {
    await as('admin');
    const first = await companion.changes(0, { limit: 2 });
    expect([first.changes.length <= 2, first.hasMore, first.reset]).toEqual([true, true, false]);
    expect((await companion.changes(first.cursor, { epoch: 'another data file' })).reset).toBe(true);
    await db.singleton('MobileCompanion').call('purgeChanges', [1]);
    expect((await companion.changes(0)).reset).toBe(true);
    expect((await companion.changes(null)).reset).toBe(false);
  });
});
