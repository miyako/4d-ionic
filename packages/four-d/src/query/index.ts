import { serializeParams, type QueryValue } from '../uri';

export type QueryParams = readonly unknown[] | Readonly<Record<string, unknown>>;

export interface QueryOptions {
  /**
   * 4D filter string, sent as is. Never concatenate user input into it: use `:1` / `:name`
   * placeholders with `params`. With `=`, an `@` in a value is a wildcard; `===` is literal.
   */
  filter?: string;
  params?: QueryParams;
  orderBy?: string;
  skip?: number;
  top?: number;
  /** Attribute paths to return, e.g. `['lastName', 'employer.name']`. */
  attributes?: string[];
  expand?: string[];
  /** Entity set lifetime in seconds. */
  timeout?: number;
}

const PLACEHOLDER = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|:([A-Za-z_]\w*)/g;

/** Rewrites `:name` placeholders to `:1`, `:2`… in order of first use, ignoring quoted text. */
export function toPositional(filter: string, params: Readonly<Record<string, unknown>>): { filter: string; params: unknown[] } {
  const order: string[] = [];
  const rewritten = filter.replace(PLACEHOLDER, (match, name?: string) => {
    if (name === undefined) return match;
    if (!Object.hasOwn(params, name)) throw new TypeError(`Missing query parameter ":${name}"`);
    if (!order.includes(name)) order.push(name);
    return `:${order.indexOf(name) + 1}`;
  });
  return { filter: rewritten, params: order.map((name) => params[name]) };
}

/** Turns options into REST query options; the caller adds `$method` and friends. */
export function serializeQuery(options: QueryOptions): Record<string, QueryValue> {
  for (const name of ['skip', 'top'] as const) {
    const value = options[name];
    if (value !== undefined && (!Number.isInteger(value) || value < 0)) throw new RangeError(`"${name}" must be a non-negative integer`);
  }
  let { filter } = options;
  let params: readonly unknown[] | undefined;
  if (Array.isArray(options.params)) params = options.params;
  else if (options.params && filter) ({ filter, params } = toPositional(filter, options.params as Record<string, unknown>));
  return {
    $filter: filter ? `"${filter}"` : undefined,
    $params: filter && params?.length ? serializeParams(params) : undefined,
    $orderby: options.orderBy ? `"${options.orderBy}"` : undefined,
    $skip: options.skip,
    $top: options.top,
    $attributes: options.attributes?.length ? options.attributes.join(',') : undefined,
    $expand: options.expand?.length ? options.expand.join(',') : undefined,
    $timeout: options.timeout,
  };
}

/** `(a) AND (b)` with the placeholders of `b` renumbered after those of `a`. */
export function andFilter(a: { filter?: string; params?: QueryParams }, filter: string, params: unknown[]): { filter: string; params: unknown[] } {
  if (!a.filter) return { filter, params };
  const base = Array.isArray(a.params) || !a.params
    ? { filter: a.filter, params: [...((a.params as unknown[] | undefined) ?? [])] }
    : toPositional(a.filter, a.params as Record<string, unknown>);
  const shifted = filter.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|:(\d+)/g, (m, n?: string) => (n === undefined ? m : `:${Number(n) + base.params.length}`));
  return { filter: `(${base.filter}) AND (${shifted})`, params: [...base.params, ...params] };
}
