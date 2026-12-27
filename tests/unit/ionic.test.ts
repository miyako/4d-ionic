import {
  conflictRows, createFourD, createOfflineClient, EntityFormModel, forceLogin, formatBoolean, formatDate, formatTime, formFields, FourDContexts, LoginModel, ManualConnectivity, MemoryStore, parseTime, PictureModel, RelationPickerModel, ServerPickerModel, SyncModel,
} from '@miyako/four-d-ionic';
import { describe, expect, it, vi } from 'vitest';
import { MockServer } from '../support/mock-server';

const wait = (ms = 10) => new Promise((r) => setTimeout(r, ms));
async function setup() {
  const server = new MockServer();
  server.seed('Employees', [{ ID: 1, lastName: 'Lovelace', salary: 1 }, { ID: 2, lastName: 'Hopper', salary: 2 }]);
  const client = createFourD({ baseUrl: 'https://mock.example', transport: server.transport, auth: forceLogin() });
  return { server, client };
}
const login = { name: 'u1', password: 'p' };

it('login form', async () => {
  const { client } = await setup();
  const model = new LoginModel(client);
  const states: boolean[] = [];
  model.subscribe(() => states.push(model.state.busy));
  expect(await model.submit({ name: 'u1', password: 'wrong' })).toBe(false);
  expect(model.state).toMatchObject({ busy: false, reason: 'denied', step: 'login' });
  const [first, second] = await Promise.all([model.submit(login), model.submit(login)]);
  expect([first, second, model.state.step]).toEqual([true, false, 'done']);
  expect(JSON.stringify(model.state)).not.toContain('"p"');
  expect(states).toEqual([true, false, true, false]);
});

it('server picker asks before it uses a scanned server', () => {
  const contexts = new FourDContexts();
  const model = new ServerPickerModel(contexts, { schemes: ['field'] });
  expect(model.propose('javascript:alert(1)')).toBe(false);
  expect(model.state.error).toBeTruthy();
  expect(model.propose('field://connect?server=https%3A%2F%2Fa.example')).toBe(true);
  expect(model.state.servers).toEqual([]);
  model.accept('a', { auth: forceLogin() });
  expect(model.state).toMatchObject({ servers: [{ id: 'a' }], proposal: undefined });
});

it('synchronization panel and conflict rows', async () => {
  const { server, client } = await setup();
  await client.auth.login(login);
  const offline = createOfflineClient({ client, store: new MemoryStore(), connectivity: new ManualConnectivity(true), scopes: { Employees: { mode: 'mirror' } }, autoSync: false });
  const model = new SyncModel(client, offline);
  await model.sync();
  await offline.dataclass<any>('Employees').update('1', { lastName: 'Mine', salary: 5 });
  await wait();
  expect(model.pending).toBe(1);
  server.write('Employees', '1', { lastName: 'Theirs' });
  await model.sync(); await wait();
  expect(model.state.lastSync).toBeInstanceOf(Date);
  expect(conflictRows(model.conflicts[0]!)).toEqual([
    { attribute: 'lastName', base: 'Lovelace', local: 'Mine', server: 'Theirs', conflicting: true },
    { attribute: 'salary', base: 1, local: 5, server: expect.anything(), conflicting: false },
  ]);
  await model.resolve(model.blocked[0]!.id, 'local');
  await model.sync(); await wait();
  expect(model.pending).toBe(0);
  model.dispose();
});

it('entity form', async () => {
  const { server, client } = await setup();
  await client.auth.login(login);
  const fields = await formFields(client, 'Employees', { attributes: ['lastName', 'birthDate', 'employer', 'photo', 'ID'], labels: { ID: 'No.' } });
  expect(fields.map((f) => [f.label, f.input])).toEqual([['Last Name', 'text'], ['Birth Date', 'date'], ['Employer', 'relation'], ['Photo', 'picture'], ['No.', 'number']]);
  const form = new EntityFormModel<any>(await client.dataclass<any>('Employees').get(1), [{ ...fields[0]!, required: true }]);
  form.set('lastName', '');
  expect([await form.save(), form.state.missing]).toEqual([false, ['lastName']]);
  form.set('lastName', 'Mine');
  server.write('Employees', '1', { lastName: 'Theirs' });
  expect([await form.save(), form.state.conflict]).toEqual([false, true]);
  await form.reload();
  expect([form.entity.get('lastName'), form.state.lost]).toEqual(['Theirs', { lastName: 'Mine' }]);
  form.set('lastName', 'Mine');
  expect([await form.save(), form.state.dirty]).toEqual([true, []]);
});

it('relation picker removes wildcards and ignores late answers', async () => {
  const { server, client } = await setup();
  await client.auth.login(login);
  const model = new RelationPickerModel(client, { dataClass: 'Employees', searchAttribute: 'lastName' });
  await Promise.all([model.search('zzz'), model.search('@')]);
  expect(model.state).toMatchObject({ busy: false, count: 2 });
  await model.search('ho@p').catch(() => undefined);
  expect(decodeURIComponent(server.log.at(-1)!.path)).toContain('@hop@');
});

it('picture frees its object URL', async () => {
  const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:1'), revoke = vi.spyOn(URL, 'revokeObjectURL').mockReturnValue();
  const model = new PictureModel();
  await model.show({ load: async () => ({ bytes: new Uint8Array([1]), contentType: 'image/png' }) } as never);
  expect(model.state.url).toBe('blob:1');
  model.dispose();
  expect([create.mock.calls.length, revoke.mock.calls.length]).toEqual([1, 1]);
});

describe('formatters', () => {
  it('formats and parses', () => {
    expect([formatDate('2026-12-31', 'en-US'), formatTime(-5_400_000), parseTime('01:30'), parseTime('-1:30:05'), parseTime('99'), formatBoolean(null), formatBoolean(true)])
      .toEqual(['Dec 31, 2026', '-01:30', 5_400_000, -5_405_000, undefined, '', 'Yes']);
  });
});
