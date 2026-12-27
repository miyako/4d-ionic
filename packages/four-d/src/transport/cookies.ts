import type { SecretStore } from '../ports';

/** `getCookies` returns `name=value` pairs that apply to the URL; `setCookies` takes raw Set-Cookie values. */
export interface CookieStore {
  getCookies(url: string): Promise<string[]>;
  setCookies(url: string, cookies: string[]): Promise<void>;
  clear(url: string): Promise<void>;
}

export interface StoredCookie {
  name: string;
  value: string;
  domain: string;
  hostOnly: boolean;
  path: string;
  /** Epoch ms; absent for a session cookie. */
  expires?: number;
  secure: boolean;
}

/** Parses one Set-Cookie value. Returns undefined when it is malformed or not allowed for the URL. */
export function parseSetCookie(header: string, url: string, now = Date.now()): StoredCookie | undefined {
  const { hostname, pathname, protocol } = new URL(url);
  const [pair = '', ...attributes] = header.split(';');
  const eq = pair.indexOf('=');
  if (eq < 1) return undefined;
  const cookie: StoredCookie = {
    name: pair.slice(0, eq).trim(), value: pair.slice(eq + 1).trim(), domain: hostname, hostOnly: true,
    path: pathname.slice(0, Math.max(1, pathname.lastIndexOf('/'))), secure: false,
  };
  let maxAge: number | undefined;
  for (const attribute of attributes) {
    const at = attribute.indexOf('=');
    const name = (at < 0 ? attribute : attribute.slice(0, at)).trim().toLowerCase();
    const value = at < 0 ? '' : attribute.slice(at + 1).trim();
    if (name === 'domain' && value) {
      const domain = value.replace(/^\./, '').toLowerCase();
      if (hostname !== domain && !hostname.endsWith(`.${domain}`)) return undefined;
      cookie.domain = domain;
      cookie.hostOnly = false;
    } else if (name === 'path' && value.startsWith('/')) cookie.path = value;
    else if (name === 'secure') cookie.secure = true;
    else if (name === 'max-age' && /^-?\d+$/.test(value)) maxAge = Number(value);
    else if (name === 'expires' && maxAge === undefined) {
      const at = Date.parse(value);
      if (!Number.isNaN(at)) cookie.expires = at;
    }
  }
  if (maxAge !== undefined) cookie.expires = maxAge <= 0 ? 0 : now + maxAge * 1000;
  if (cookie.secure && protocol !== 'https:') return undefined;
  return cookie;
}

const matches = (cookie: StoredCookie, url: URL, now: number): boolean =>
  (cookie.hostOnly ? url.hostname === cookie.domain : url.hostname === cookie.domain || url.hostname.endsWith(`.${cookie.domain}`))
  && (url.pathname === cookie.path || url.pathname.startsWith(cookie.path.endsWith('/') ? cookie.path : `${cookie.path}/`))
  && (!cookie.secure || url.protocol === 'https:')
  && (cookie.expires === undefined || cookie.expires > now);

/** In-memory jar. One instance per context keeps sessions isolated. */
export class MemoryCookieStore implements CookieStore {
  protected cookies: StoredCookie[] = [];

  async getCookies(url: string): Promise<string[]> {
    const target = new URL(url);
    const now = Date.now();
    return this.cookies.filter((c) => matches(c, target, now))
      .sort((a, b) => b.path.length - a.path.length)
      .map((c) => `${c.name}=${c.value}`);
  }

  async setCookies(url: string, cookies: string[]): Promise<void> {
    const now = Date.now();
    for (const header of cookies) {
      const next = parseSetCookie(header, url, now);
      if (!next) continue;
      this.cookies = this.cookies.filter((c) => !(c.name === next.name && c.domain === next.domain && c.path === next.path));
      if (next.expires === undefined || next.expires > now) this.cookies.push(next);
    }
  }

  async clear(url: string): Promise<void> {
    const { hostname } = new URL(url);
    this.cookies = this.cookies.filter((c) => c.domain !== hostname && !hostname.endsWith(`.${c.domain}`));
  }
}

/** Jar persisted through a SecretStore (Keychain / Keystore), under a per-context key. */
export class PersistentCookieStore extends MemoryCookieStore {
  private loading?: Promise<void>;
  private readonly key: string;

  constructor(private readonly secrets: SecretStore, namespace: string) {
    super();
    this.key = `fourd.cookies.${namespace}`;
  }

  private load(): Promise<void> {
    return (this.loading ??= this.secrets.get(this.key).then((raw) => {
      if (!raw) return;
      try { this.cookies = JSON.parse(raw) as StoredCookie[]; } catch { this.cookies = []; }
    }));
  }

  private persist(): Promise<void> {
    return this.cookies.length ? this.secrets.set(this.key, JSON.stringify(this.cookies)) : this.secrets.remove(this.key);
  }

  override async getCookies(url: string): Promise<string[]> { await this.load(); return super.getCookies(url); }

  override async setCookies(url: string, cookies: string[]): Promise<void> {
    await this.load();
    const before = JSON.stringify(this.cookies.map((c) => [c.name, c.value]));
    await super.setCookies(url, cookies);
    // 4D repeats the same Set-Cookie on every response: only touch the keychain when a value changes.
    if (JSON.stringify(this.cookies.map((c) => [c.name, c.value])) !== before) await this.persist();
  }

  override async clear(url: string): Promise<void> { await this.load(); await super.clear(url); await this.persist(); }
}
