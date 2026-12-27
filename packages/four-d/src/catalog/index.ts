import { FourDNotFoundError, FourDProtocolError } from '../errors';
import { isObject } from '../protocol';
import { sha256 } from './sha256';

export { sha256 } from './sha256';

export interface AttributeInfo {
  name: string;
  kind: 'storage' | 'relatedEntity' | 'relatedEntities' | 'alias' | 'calculated' | (string & {});
  /** 4D type name, e.g. `string`, `long`, `date`, `image`; for relations the target class name. */
  type: string;
  readOnly: boolean;
  notNull: boolean;
  autoSequence: boolean;
  unique: boolean;
  /** Target dataclass of a relation. */
  relatedDataClass?: string;
  inverseName?: string;
  foreignKey?: string;
  /** Untouched server metadata, including fields this SDK does not know. */
  raw: Readonly<Record<string, unknown>>;
}

export type FunctionScope = 'dataStore' | 'dataClass' | 'entity' | 'entityCollection' | 'singleton';
export interface FunctionInfo {
  name: string;
  appliesTo: FunctionScope | (string & {});
  allowedOnHttpGet: boolean;
  raw: Readonly<Record<string, unknown>>;
}

export interface DataClassInfo {
  name: string;
  collectionName: string;
  keys: string[];
  attributes: ReadonlyMap<string, AttributeInfo>;
  functions: ReadonlyMap<string, FunctionInfo>;
  hash: string;
  raw: Readonly<Record<string, unknown>>;
}
export interface SingletonInfo { name: string; functions: ReadonlyMap<string, FunctionInfo>; raw: Readonly<Record<string, unknown>> }

export interface CatalogDiff { changed: boolean; dataClasses: string[]; datastore: boolean }

/** Per-start or physical details that do not affect clients. */
const VOLATILE = new Set(['__UNIQID', '__BASEID', 'dataURI', 'tableNumber', 'fieldPos', 'from', 'indexed', 'events', 'scope']);

/** Order-independent JSON: object keys and named list entries are sorted. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    const items = value.map((v) => ({ name: isObject(v) && typeof v['name'] === 'string' ? v['name'] : undefined, text: canonicalJson(v) }));
    if (items.every((i) => i.name !== undefined)) items.sort((a, b) => (a.name! < b.name! ? -1 : a.name! > b.name! ? 1 : 0));
    return `[${items.map((i) => i.text).join(',')}]`;
  }
  if (isObject(value)) {
    return `{${Object.keys(value).filter((k) => !VOLATILE.has(k) && value[k] !== undefined).sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

const list = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter(isObject) : []);
const text = (value: unknown): string => (typeof value === 'string' ? value : '');

const functionsOf = (raw: unknown, fallback: FunctionScope): Map<string, FunctionInfo> =>
  new Map(list(raw).map((m) => [text(m['name']), {
    name: text(m['name']), appliesTo: text(m['applyTo']) || fallback, allowedOnHttpGet: m['allowedOnHTTPGET'] === true, raw: m,
  }]));

/** What the server exposes to the current session. It is not the complete database structure. */
export class Catalog {
  readonly name: string;
  readonly hash: string;
  readonly dataClasses: ReadonlyMap<string, DataClassInfo>;
  readonly functions: ReadonlyMap<string, FunctionInfo>;
  readonly singletons: ReadonlyMap<string, SingletonInfo>;

  constructor(readonly raw: Readonly<Record<string, unknown>>) {
    if (!isObject(raw) || !Array.isArray(raw['dataClasses'] ?? [])) throw new FourDProtocolError('Unexpected catalog format');
    const classes = list(raw['dataClasses']);
    const byCollection = new Map(classes.map((c) => [text(c['collectionName']), text(c['name'])]));
    this.name = text(raw['__NAME']);
    this.dataClasses = new Map(classes.map((c) => [text(c['name']), {
      name: text(c['name']),
      collectionName: text(c['collectionName']),
      keys: list(c['key']).map((k) => text(k['name'])),
      attributes: new Map(list(c['attributes']).map((a) => [text(a['name']), attributeOf(a, byCollection)])),
      functions: functionsOf(c['methods'], 'dataClass'),
      hash: sha256(canonicalJson(c)),
      raw: c,
    }]));
    this.functions = functionsOf(raw['methods'], 'dataStore');
    this.singletons = new Map(list(raw['singletons']).map((s) => [text(s['name']), {
      name: text(s['name']), functions: functionsOf(s['methods'], 'singleton'), raw: s,
    }]));
    this.hash = sha256(canonicalJson({ dataClasses: classes, methods: raw['methods'] ?? [], singletons: raw['singletons'] ?? [] }));
  }

  dataClass(name: string): DataClassInfo {
    const info = this.dataClasses.get(name);
    if (!info) throw new FourDNotFoundError(`The catalog does not expose a dataclass "${name}"`, { reason: 'dataClass' });
    return info;
  }

  /** Hash per dataclass, as stored in generated code and offline metadata. */
  dataClassHashes(): Record<string, string> {
    return Object.fromEntries([...this.dataClasses].map(([name, c]) => [name, c.hash]));
  }

  /** Compares with a stored `{hash, dataClasses}` and names what was added, removed or altered. */
  diff(previous: { hash: string; dataClasses?: Record<string, string> }): CatalogDiff {
    const changed = previous.hash !== this.hash;
    const before = previous.dataClasses;
    if (!changed || !before) return { changed, dataClasses: [], datastore: false };
    const now = this.dataClassHashes();
    const dataClasses = [...new Set([...Object.keys(before), ...Object.keys(now)])].filter((n) => before[n] !== now[n]).sort();
    return { changed, dataClasses, datastore: dataClasses.length === 0 };
  }
}

function attributeOf(a: Record<string, unknown>, byCollection: Map<string, string>): AttributeInfo {
  const kind = text(a['kind']);
  const type = text(a['type']);
  return {
    name: text(a['name']), kind, type,
    readOnly: a['readOnly'] === true || (kind === 'relatedEntities'),
    notNull: a['not_null'] === true, autoSequence: a['autosequence'] === true, unique: a['unique'] === true,
    relatedDataClass: kind === 'relatedEntity' ? type : kind === 'relatedEntities' ? byCollection.get(type) ?? type.replace(/Selection$/, '') : undefined,
    inverseName: text(a['inverseName']) || undefined,
    foreignKey: text(a['foreignKey']) || undefined,
    raw: a,
  };
}
