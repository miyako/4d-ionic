import { FourDProtocolError } from '../errors';

/** Strict percent-encoding: also escapes the characters 4D uses as path syntax. */
export const encodeSegment = (text: string): string =>
  encodeURIComponent(text).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/**
 * 4D decodes the path before parsing it, so `)` ends a key and `,` separates keys even when
 * percent-encoded. Such keys can only be reached through a `===` filter on the key attribute.
 */
export const isAddressableKey = (key: string | number): boolean => !/[),]/.test(String(key)) && String(key) !== '';

/**
 * `$params` wire form: a JSON array inside single quotes, with inner apostrophes as \u0027.
 * The unquoted form shown in some examples breaks on backslashes, quotes and dates.
 */
export const serializeParams = (params: readonly unknown[]): string =>
  `'${JSON.stringify(params).replace(/'/g, '\\u0027')}'`;

export type QueryValue = string | number | boolean | undefined;

export interface PathOptions {
  key?: string | number;
  attributes?: readonly string[];
  /** Class function name. */
  call?: string;
  entitySet?: string;
}

/** The only place REST URLs are assembled. */
export class UriBuilder {
  /** Normalized `scheme://host[:port]/prefix/rest`. */
  readonly root: string;
  readonly origin: string;

  constructor(baseUrl: string, restPath = '/rest') {
    const url = new URL(baseUrl);
    this.origin = url.origin;
    const join = [url.pathname, restPath].map((p) => p.replace(/^\/+|\/+$/g, '')).filter(Boolean).join('/');
    this.root = `${url.origin}/${join}`;
  }

  private build(segments: string[], query: Record<string, QueryValue> = {}): string {
    const pairs = Object.entries(query)
      .filter((e): e is [string, string | number | boolean] => e[1] !== undefined)
      .map(([name, value]) => `${name.startsWith('$') ? `$${encodeSegment(name.slice(1))}` : encodeSegment(name)}=${encodeSegment(String(value))}`);
    return [this.root, ...segments].join('/') + (pairs.length ? `?${pairs.join('&')}` : '');
  }

  catalog(sub?: string, query?: Record<string, QueryValue>): string {
    return this.build(sub === undefined ? ['$catalog'] : ['$catalog', sub === '$all' ? sub : encodeSegment(sub)], query);
  }

  dataClass(name: string, path: PathOptions = {}, query?: Record<string, QueryValue>): string {
    let head = encodeSegment(name);
    if (path.key !== undefined) {
      if (!isAddressableKey(path.key)) {
        throw new FourDProtocolError(`Key ${JSON.stringify(path.key)} cannot be expressed in a 4D REST path`, { reason: 'unaddressableKey' });
      }
      head += `(${encodeSegment(String(path.key))})`;
    }
    const segments = [head];
    if (path.attributes?.length) segments.push(path.attributes.map(encodeSegment).join(','));
    if (path.call) segments.push(encodeSegment(path.call));
    if (path.entitySet) segments.push('$entityset', encodeSegment(path.entitySet));
    return this.build(segments, query);
  }

  singleton(name: string, fn: string, query?: Record<string, QueryValue>): string {
    return this.build(['$singleton', encodeSegment(name), encodeSegment(fn)], query);
  }

  /** `POST /rest/$entityset/$release`. The 4D docs wrongly put a dataclass name in front. */
  releaseEntitySets(): string { return this.build(['$entityset', '$release']); }

  upload(query: Record<string, QueryValue>): string { return this.build(['$upload'], query); }
  directoryLogin(): string { return this.build(['$directory', 'login']); }
  info(): string { return this.build(['$info']); }

  /** Resolves a server-issued URI such as `/rest/Employees[1]/photo?...`; other origins are refused. */
  resolve(uri: string, extra: Record<string, QueryValue> = {}): string {
    const url = new URL(uri, this.origin);
    if (url.origin !== this.origin) throw new FourDProtocolError('Refusing a URI from another origin', { reason: 'foreignOrigin' });
    const names = new Set([...url.searchParams.keys()]);
    const added = Object.entries(extra).filter(([k, v]) => v !== undefined && !names.has(k))
      .map(([k, v]) => `${k}=${encodeSegment(String(v))}`).join('&');
    return url.toString() + (added ? (url.search ? '&' : '?') + added : '');
  }
}
