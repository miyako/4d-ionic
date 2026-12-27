import {
  DeferredRelation, encodeValue, Entity, EntitySelection, MediaResource, UploadRef,
  type DataClassInfo, type Entity as EntityType,
} from '@miyako/four-d';
import type { Values } from './types';

export const TMP = 'tmp:';
export const isTemporary = (key: unknown): key is string => typeof key === 'string' && key.startsWith(TMP);

/** Placeholder stored instead of media bytes. `version` changes whenever the record does. */
export interface MediaMark { __media: { uri: string; contentType?: string } }
export interface UploadMark { __upload: { blob: string; kind: 'picture' | 'blob'; contentType?: string } }

export const isMediaMark = (v: unknown): v is MediaMark => typeof v === 'object' && v !== null && '__media' in v;
export const isUploadMark = (v: unknown): v is UploadMark => typeof v === 'object' && v !== null && '__upload' in v;

/** Server entity to JSON values: dates as `YYYY-MM-DD`, relations as `{__KEY}`, media as placeholders. */
export function toLocalValues(entity: EntityType<Values>, info: DataClassInfo | undefined): Values {
  const out: Values = {};
  for (const [name, value] of Object.entries(entity.values())) {
    if (value instanceof EntitySelection || info?.attributes.get(name)?.kind === 'relatedEntities') continue;
    if (value instanceof MediaResource) out[name] = { __media: { uri: value.uri, contentType: value.contentType } };
    else if (value instanceof Entity) out[name] = { __KEY: value.key };
    else if (value instanceof DeferredRelation) { if (value.key !== undefined) out[name] = { __KEY: value.key }; } else out[name] = value;
  }
  return out;
}

/** User input to wire values. */
export function toWire(values: Values, info: DataClassInfo | undefined, dataClass: string): Values {
  const out: Values = {};
  for (const [name, value] of Object.entries(values)) {
    if (value === undefined) continue;
    const attribute = info?.attributes.get(name);
    if (info && !attribute) throw new TypeError(`${dataClass} has no attribute "${name}"`);
    if (attribute?.readOnly) throw new TypeError(`${dataClass}.${name} is read-only`);
    if (value instanceof UploadRef) throw new TypeError('Server upload IDs expire; use attachMedia() for offline changes');
    out[name] = encodeValue(value, attribute?.type);
  }
  return out;
}

const plain = (value: unknown): unknown => (value === undefined ? null : value);
/** Null and missing are the same: update responses leave null attributes out. */
export const sameValue = (a: unknown, b: unknown): boolean =>
  a === b || (typeof plain(a) === typeof plain(b) && canonicalOf(plain(a)) === canonicalOf(plain(b)));

const canonicalOf = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonicalOf).join(',')}]`;
  if (value && typeof value === 'object') {
    const o = value as Values;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonicalOf(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
};


/** Replaces a temporary key wherever it is used as a value or relation key. */
export function replaceKey(value: unknown, from: string, to: string, numeric: (name: string) => boolean, name = ''): unknown {
  if (value === from) return numeric(name) ? Number(to) : to;
  if (Array.isArray(value)) return value.map((v) => replaceKey(v, from, to, numeric, name));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, k === '__KEY' && v === from ? to : replaceKey(v, from, to, numeric, k)]));
  }
  return value;
}

export function mentions(value: unknown, test: (key: string) => boolean): boolean {
  if (typeof value === 'string') return test(value);
  if (Array.isArray(value)) return value.some((v) => mentions(v, test));
  return value !== null && typeof value === 'object' && Object.values(value).some((v) => mentions(v, test));
}

export interface MergeOutcome { payload: Values; conflicts: string[] }

/** Three-way comparison of the locally changed attributes. */
export function threeWay(base: Values, local: Values, server: Values): MergeOutcome {
  const conflicts: string[] = [];
  const payload: Values = {};
  for (const [name, desired] of Object.entries(local)) {
    if (sameValue(server[name], desired)) continue;
    payload[name] = desired;
    if (!sameValue(server[name], base[name])) conflicts.push(name);
  }
  return { payload, conflicts };
}
