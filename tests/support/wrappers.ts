import { createFourD, forceLogin } from '@miyako/four-d';
import { MockServer } from './mock-server';

export const wait = (ms = 15) => new Promise((r) => setTimeout(r, ms));

/** A logged-in client on three employees, for the framework wrappers. */
export async function loggedIn() {
  const server = new MockServer();
  server.seed('Employees', [1, 2, 3].map((ID) => ({ ID, lastName: `N${ID}` })));
  const client = createFourD({ baseUrl: 'https://mock.example', transport: server.transport, auth: forceLogin() });
  await client.auth.login({ name: 'u1', password: 'p' });
  return { server, client };
}

/** Stand-in for an offline dataclass. */
export function liveSource() {
  const listeners = new Set<() => void>();
  let n = 0;
  return { query: async () => ++n, watch: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; }, change: () => { for (const l of listeners) l(); }, listeners };
}
