/** Reserved properties 4D adds to entities and selections. */
export interface EntityEnvelope {
  __KEY?: string | number;
  __STAMP?: number;
  __TIMESTAMP?: string;
  __GlobalStamp?: number;
  __DATACLASS?: string;
  __STATUS?: { success?: boolean; status?: number; statusText?: string };
  __ERROR?: unknown[];
  uri?: string;
  [attribute: string]: unknown;
}

export interface SelectionEnvelope {
  __ENTITIES: EntityEnvelope[];
  __DATACLASS?: string;
  __COUNT: number;
  __FIRST: number;
  __SENT?: number;
  __GlobalStamp?: number;
  __ENTITYSET?: string;
}

export interface Deferred { __deferred: { uri: string; __KEY?: string; image?: boolean } }

export const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export const isSelection = (v: unknown): v is SelectionEnvelope => isObject(v) && Array.isArray(v['__ENTITIES']);
export const isEntity = (v: unknown): v is EntityEnvelope => isObject(v) && v['__KEY'] !== undefined && !isSelection(v);
export const isDeferred = (v: unknown): v is Deferred => isObject(v) && isObject(v['__deferred']);

/** Attribute names only: everything 4D adds itself is dropped. */
export const isReserved = (name: string): boolean => (name.startsWith('__') && name !== '__GlobalStamp') || name === 'uri';

/**
 * Decodes a JSON body. When a session limit is hit, 4D 21.2 writes the error over a longer body and
 * leaves its tail in place, so on failure the first complete JSON value is used instead.
 */
export function parseBody(text: string): unknown {
  const source = text.trim();
  if (!source) return undefined;
  try { return JSON.parse(source); } catch { /* fall through */ }
  if (source[0] !== '{' && source[0] !== '[') return undefined;
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (quoted) {
      if (c === '\\') i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === '{' || c === '[') depth++;
    else if ((c === '}' || c === ']') && --depth === 0) {
      try { return JSON.parse(source.slice(0, i + 1)); } catch { return undefined; }
    }
  }
  return undefined;
}

/**
 * 4D sends a date as `10!1!1960` when reading, `!!1960-01-10!!` after a write and ISO elsewhere.
 * All become `YYYY-MM-DD`; blank dates become null.
 */
export function normalizeDate(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const pad = (n: string, w = 2) => n.padStart(w, '0');
  const dmy = /^(\d{1,2})!(\d{1,2})!(\d{1,4})$/.exec(value);
  const iso = dmy ? `${pad(dmy[3]!, 4)}-${pad(dmy[2]!)}-${pad(dmy[1]!)}` : /^(?:!!)?(\d{4}-\d{2}-\d{2})(?:!!)?$/.exec(value)?.[1];
  if (iso === undefined) return value;
  return iso.startsWith('0000') ? null : iso;
}

/** Time attributes travel as milliseconds, but filters compare them in seconds. */
export const durationToFilterSeconds = (ms: number): number => Math.round(ms / 1000);
