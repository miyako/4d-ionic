import { readFileSync } from 'node:fs';
import { createFourD, FetchTransport, forceLogin, MemoryCookieStore, type FourDClient, type FourDConfig } from '@miyako/four-d';

const reference = new URL('../../server/reference/', import.meta.url);
const settings = JSON.parse(readFileSync(new URL('Resources/server.json', reference), 'utf8')) as { httpPort: number };
export const LIVE_URL = process.env['FOURD_TEST_URL'] ?? `http://127.0.0.1:${settings.httpPort}`;
const seed = JSON.parse(readFileSync(new URL('Resources/seed.json', reference), 'utf8')) as { users: { login: string; password: string; email?: string }[] };

export const credentials = (login: string) => {
  const user = seed.users.find((u) => u.login === login);
  if (!user) throw new Error(`No seeded user ${login}`);
  return { name: user.login, password: user.password };
};
export const emailOf = (login: string): string => seed.users.find((u) => u.login === login)!.email!;
export const photo = (): Uint8Array => new Uint8Array(readFileSync(new URL('Resources/photo.png', reference)));
export const mailbox = (hash: string): string => readFileSync(new URL(`Data/mailbox/${hash}.txt`, reference), 'utf8').trim();

/**
 * One cookie jar per process slot. Logging in again on the same cookie reuses its licence seat, while a
 * new cookie would take another one; the pool on a development machine is small.
 */
const jars = new Map<string, MemoryCookieStore>();
export const jar = (slot: string): MemoryCookieStore => { const j = jars.get(slot) ?? new MemoryCookieStore(); jars.set(slot, j); return j; };

export const liveClient = (slot: string, extra: Partial<FourDConfig> = {}): FourDClient => createFourD({
  baseUrl: LIVE_URL, transport: new FetchTransport({ cookieMode: 'manual' }), cookieStore: jar(slot),
  auth: forceLogin({ logoutFunction: 'logout' }), security: { allowInsecureLocalhost: true }, session: { keepCookieOnLogout: true }, ...extra,
});
