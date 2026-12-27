import { checkServerUrl, type FourDConfig } from '../client/config';
import { FourDProtocolError } from '../errors';

export interface ConnectLink {
  /** Normalized server URL. Show `host` to the user and ask before using it. */
  server: string;
  host: string;
  appId?: string;
  environment?: string;
}

export interface ConnectLinkOptions {
  /** Accepted link schemes, e.g. `['myapp']`. */
  schemes: string[];
  /** When set, only these hosts may be configured. */
  allowedHosts?: string[];
  security?: FourDConfig['security'];
}

const ALLOWED = new Set(['server', 'appId', 'environment']);
const reject = (message: string) => new FourDProtocolError(message, { reason: 'connectLink' });

/**
 * Parses `myapp://connect?server=https%3A%2F%2F…&appId=…` from a QR code or deep link. Unknown fields are
 * refused, so a link can never carry credentials or a session.
 */
export function parseConnectLink(link: string, options: ConnectLinkOptions): ConnectLink {
  if (link.length > 2048) throw reject('The link is too long');
  const match = /^([a-z][a-z0-9+.-]*):\/\/connect\/?\?([^#]*)$/i.exec(link.trim());
  if (!match || !options.schemes.some((s) => s.toLowerCase() === match[1]!.toLowerCase())) throw reject('Not a connect link of this app');
  const fields = new URLSearchParams(match[2]);
  for (const name of new Set(fields.keys())) {
    if (!ALLOWED.has(name)) throw reject(`Unexpected field "${name}"`);
    if (fields.getAll(name).length > 1) throw reject(`Repeated field "${name}"`);
  }
  const url = checkServerUrl(fields.get('server') ?? '', options.security);
  if (options.allowedHosts && !options.allowedHosts.includes(url.host)) throw reject(`Host "${url.host}" is not allowed`);
  const token = (name: string): string | undefined => {
    const value = fields.get(name);
    if (value === null) return undefined;
    if (!/^[\w.-]{1,80}$/.test(value)) throw reject(`Invalid ${name}`);
    return value;
  };
  return { server: url.origin + url.pathname.replace(/\/+$/, ''), host: url.host, appId: token('appId'), environment: token('environment') };
}

export function buildConnectLink(scheme: string, link: { server: string; appId?: string; environment?: string }): string {
  const fields = new URLSearchParams(Object.entries(link).filter((e): e is [string, string] => typeof e[1] === 'string' && ALLOWED.has(e[0])));
  return `${scheme}://connect?${fields}`;
}
