import type { LocalEntity } from '@miyako/four-d-offline';
import { createBackend, type Employee } from './backend';

const app = document.querySelector<HTMLElement>('#app')!;

/** Builds an element. Text always goes through `textContent`, so data can never become markup. */
function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

async function start(): Promise<void> {
  const { client, offline, employees } = await createBackend();
  const status = el('p', { id: 'status' });
  const message = el('p', { id: 'message' });
  const body = el('section');
  app.replaceChildren(el('h1', { textContent: '4D Employees' }), status, message, body);
  const guard = (work: () => Promise<unknown>) => () => { message.textContent = ''; work().catch((error: unknown) => { message.textContent = error instanceof Error ? error.message : String(error); }); };

  const showStatus = async () => {
    const waiting = client.auth.isAuthenticated ? (await offline.pending()).length : 0;
    status.textContent = `${client.state.status}${waiting ? `, ${waiting} unsent` : ''}`;
  };

  const loginView = () => {
    const name = el('input', { name: 'user', placeholder: 'User', autocapitalize: 'off', autocomplete: 'username' });
    const password = el('input', { name: 'password', placeholder: 'Password', type: 'password', autocomplete: 'current-password' });
    const form = el('form', {}, name, password, el('button', { textContent: 'Log in' }));
    form.onsubmit = (event) => { event.preventDefault(); guard(async () => { await client.auth.login({ name: name.value, password: password.value }); await listView(); })(); };
    body.replaceChildren(form);
  };

  const listView = async () => {
    const { entities } = await employees.query({ orderBy: 'lastName' });
    const row = (e: LocalEntity<Employee>) => el('li', {}, el('button', { textContent: `${e.values.lastName ?? ''}, ${e.values.firstName ?? ''}${e.pending ? ' (unsent)' : ''}${e.conflict ? ' (conflict)' : ''}`, onclick: () => { editView(e); } }));
    body.replaceChildren(
      el('button', { textContent: 'New', onclick: () => { editView(); } }),
      el('button', { textContent: 'Sync', onclick: guard(() => offline.sync()) }),
      el('button', { textContent: 'Log out', onclick: guard(async () => {
        const waiting = (await offline.pending()).length;
        if (waiting && !confirm(`Discard ${waiting} unsent changes?`)) return;
        await client.auth.logout({ discardPending: true });
        loginView();
      }) }),
      el('ul', {}, ...entities.map(row)),
    );
    await showStatus();
  };

  let editing = false;
  const editView = (entity?: LocalEntity<Employee>) => {
    editing = true;
    const first = el('input', { name: 'firstName', placeholder: 'First name', value: entity?.values.firstName ?? '' });
    const last = el('input', { name: 'lastName', placeholder: 'Last name', value: entity?.values.lastName ?? '', required: true });
    const close = async () => { editing = false; await listView(); };
    const form = el('form', {}, first, last, el('button', { textContent: 'Save' }), el('button', { type: 'button', textContent: 'Cancel', onclick: guard(close) }));
    if (entity) form.append(el('button', { type: 'button', textContent: 'Delete', onclick: guard(async () => { await employees.delete(entity.key); await close(); }) }));
    form.onsubmit = (event) => {
      event.preventDefault();
      guard(async () => {
        const values = { firstName: first.value, lastName: last.value };
        if (entity) await employees.update(entity.key, values);
        else await employees.create({ ...values, companyID: 1 });
        await close();
      })();
    };
    body.replaceChildren(form);
  };

  employees.watch(() => { if (!editing && client.auth.isAuthenticated) void listView(); });
  client.on('state', () => { void showStatus(); });
  if (client.auth.isAuthenticated) await listView(); else { loginView(); await showStatus(); }
}

if (import.meta.env.MODE === 'native-test') void import('./native-tests').then((m) => m.run(app));
else void start();
