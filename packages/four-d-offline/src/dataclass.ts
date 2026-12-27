import {
  FourDNetworkError, FourDNotFoundError, FourDOfflineError, FourDRejectedError, sha256, type QueryOptions, type Unsubscribe,
} from '@miyako/four-d';
import { uuid, type OfflineClient } from './client';
import type { IdentityScope } from './scope';
import type { QueryCache } from './scope';
import type { LocalEntity, LocalRecord, LocalSelection, OfflineScope, OutboxOperation, Values } from './types';
import { isMediaMark, isTemporary, isUploadMark, toLocalValues, toWire } from './values';

export interface LocalQuery<T> {
  /** JavaScript condition. 4D filter strings are evaluated by the server only. */
  where?: (values: Partial<T>, key: string) => boolean;
  /** `"lastName asc, salary desc"`. */
  orderBy?: string;
  skip?: number;
  top?: number;
}

/** One class as seen by the app: local data first, synchronized in the background. */
export class OfflineDataClass<T = Values> {
  constructor(private readonly offline: OfflineClient, readonly name: string, private readonly config: OfflineScope) {}

  // ---- reading ------------------------------------------------------------------------------------------

  async get(key: string | number): Promise<LocalEntity<T>> {
    const scope = await this.storage();
    const id = await this.realKey(scope, String(key));
    if (this.config.mode === 'cache') return this.cachedGet(scope, id);
    const record = await scope.record(this.name, id);
    if (!record || record.deleted) throw new FourDNotFoundError(`${this.name} ${id} is not available locally`, { reason: 'entity' });
    return this.entity(record, await scope.operations());
  }

  /** Queries the local copy. Changes that were not sent yet are included. */
  async query(query: LocalQuery<T> = {}): Promise<LocalSelection<T>> {
    if (this.config.mode === 'cache') throw new TypeError('A cached class is queried with fetch()');
    const scope = await this.storage();
    const operations = await scope.operations();
    let rows = (await scope.records(this.name)).filter((r) => !r.deleted);
    if (query.where) rows = rows.filter((r) => query.where!(r.values as Partial<T>, r.key));
    rows.sort(comparator(query.orderBy));
    const skip = query.skip ?? 0;
    const page = rows.slice(skip, query.top === undefined ? undefined : skip + query.top);
    return { source: 'local', count: rows.length, entities: page.map((r) => this.entity(r, operations)) };
  }

  /** Cache mode: runs a server query, or answers from the local copy while it is fresh or offline. */
  async fetch(options: QueryOptions = {}): Promise<LocalSelection<T>> {
    if (this.config.mode !== 'cache') throw new TypeError('fetch() is for cached classes; use query()');
    const scope = await this.storage();
    const id = sha256(JSON.stringify([options.filter, options.params, options.orderBy, options.skip, options.top, options.attributes]));
    const cached = await scope.store.get<QueryCache>(scope.queries(this.name), id);
    const load = async (entry: QueryCache): Promise<LocalSelection<T>> => {
      const rows = await Promise.all(entry.keys.map((k) => scope.record(this.name, k)));
      return { source: 'local', count: entry.count, entities: rows.filter((r): r is LocalRecord => r !== undefined).map((r) => this.entity(r, [])) };
    };
    if (cached && this.fresh(cached.fetchedAt)) return load(cached);
    try {
      this.requireOnline(await this.offline.online());
      const page = await this.offline.client.dataclass<Values>(this.name).query({ ...options, attributes: options.attributes ?? this.config.attributes }).fetch();
      const info = this.offline.client.internals.cachedInfo(this.name);
      const now = Date.now();
      const entry: QueryCache = { id, keys: page.entities.map((e) => e.key!), count: page.count, fetchedAt: now };
      await scope.store.apply([
        ...page.entities.map((e) => scope.put(this.name, { key: e.key!, stamp: e.stamp, timestamp: e.timestamp, values: toLocalValues(e, info), fetchedAt: now })),
        { op: 'put', collection: scope.queries(this.name), key: id, value: entry },
      ]);
      return await load(entry);
    } catch (error) {
      if (cached && this.mayServeStale(error)) return load(cached);
      throw error;
    }
  }

  /** Bytes of a locally kept or attached picture or blob; loads from the server when allowed. */
  async media(key: string | number, attribute: keyof T & string): Promise<{ bytes: Uint8Array; contentType?: string } | null> {
    const scope = await this.storage();
    const id = await this.realKey(scope, String(key));
    const value = (await scope.record(this.name, id))?.values[attribute];
    if (isUploadMark(value)) {
      const bytes = await scope.blobs?.get(value.__upload.blob);
      return bytes ? { bytes, contentType: value.__upload.contentType } : null;
    }
    const blobKey = scope.blobKey(this.name, id, attribute);
    const bytes = await scope.blobs?.get(blobKey);
    if (bytes) return { bytes, contentType: (await scope.meta<{ contentType?: string }>(`media|${blobKey}`))?.contentType };
    if (value === null || (value !== undefined && !isMediaMark(value))) return null;
    this.requireOnline(await this.offline.online());
    return (await (await this.offline.client.dataclass<Values>(this.name).get(id, [attribute])).media(attribute)?.load()) ?? null;
  }

  watch(listener: (keys: string[] | undefined) => void): Unsubscribe {
    return this.offline.on('change', (e) => { if (e.dataClass === this.name) listener(e.keys); });
  }

  // ---- writing ------------------------------------------------------------------------------------------

  /** Stores a new record locally under a temporary key and queues its creation. */
  async create(values: Partial<T>): Promise<LocalEntity<T>> {
    const scope = await this.writable();
    const payload = await this.wire(values as Values);
    const token = this.config.idempotencyAttribute;
    if (token && payload[token] === undefined) payload[token] = uuid();
    const record: LocalRecord = { key: `tmp:${uuid()}`, values: payload, fetchedAt: Date.now() };
    await scope.exclusive(() => this.offline.enqueue(scope, { kind: 'create', dataClass: this.name, key: record.key, payload }, [scope.put(this.name, record)]));
    return this.changed(scope, record.key);
  }

  /** Changes attributes locally and queues the update, merging it into an unsent earlier change. */
  async update(key: string | number, values: Partial<T>): Promise<LocalEntity<T>> {
    const scope = await this.writable();
    const payload = await this.wire(values as Values);
    const id = await scope.exclusive(async () => {
      const real = await this.realKey(scope, String(key));
      const record = await scope.record(this.name, real);
      if (!record || record.deleted) throw new FourDNotFoundError(`${this.name} ${real} is not available locally`, { reason: 'entity' });
      const next = { ...record, values: { ...record.values, ...payload } };
      const mergeable = await this.mergeable(scope, real);
      if (mergeable && mergeable.kind !== 'delete') {
        for (const name of Object.keys(payload)) if (mergeable.baseValues && !(name in mergeable.payload)) mergeable.baseValues[name] = record.values[name] ?? null;
        Object.assign(mergeable, { payload: { ...mergeable.payload, ...payload }, state: 'pending', error: undefined });
        await scope.store.apply([scope.put(this.name, next), scope.putOp(mergeable)]);
        this.offline.emit('outbox', { pending: (await scope.operations()).length });
      } else {
        const baseValues = Object.fromEntries(Object.keys(payload).map((n) => [n, record.values[n] ?? null]));
        await this.offline.enqueue(scope, { kind: 'update', dataClass: this.name, key: real, payload, baseValues, baseStamp: record.stamp }, [scope.put(this.name, next)]);
      }
      return real;
    });
    return this.changed(scope, id);
  }

  /** Hides the record and queues its deletion. A record that never reached the server just disappears. */
  async delete(key: string | number): Promise<void> {
    const scope = await this.writable();
    const id = await scope.exclusive(async () => {
      const real = await this.realKey(scope, String(key));
      const record = await scope.record(this.name, real);
      if (!record || record.deleted) throw new FourDNotFoundError(`${this.name} ${real} is not available locally`, { reason: 'entity' });
      const operations = await scope.operations();
      const own = operations.filter((o) => o.dataClass === this.name && o.key === real);
      const neverSent = own.every((o) => o.attempts === 0 && o.state === 'pending');
      const referenced = operations.some((o) => !own.includes(o) && JSON.stringify(o.payload).includes(real));
      if (isTemporary(real) && neverSent && !referenced && !own.some((o) => o.kind === 'action')) {
        await scope.store.apply([scope.drop(this.name, real), ...own.map((o) => scope.dropOp(o))]);
        this.offline.emit('outbox', { pending: (await scope.operations()).length });
        return real;
      }
      const last = await this.mergeable(scope, real);
      const replaced = last?.kind === 'update' ? last : undefined;
      const base = replaced ? { ...record.values, ...replaced.baseValues } : record.values;
      await this.offline.enqueue(scope, {
        kind: 'delete', dataClass: this.name, key: real, payload: {}, baseValues: this.comparable(base), baseStamp: replaced ? replaced.baseStamp : record.stamp,
      }, [scope.put(this.name, { ...record, deleted: true }), ...(replaced ? [scope.dropOp(replaced)] : [])]);
      return real;
    });
    this.offline.emit('change', { dataClass: this.name, keys: [id] });
  }

  /** Attaches a picture or blob; it is uploaded when the change is sent. */
  async attachMedia(key: string | number, attribute: keyof T & string, bytes: Uint8Array, options: { kind?: 'picture' | 'blob'; contentType?: string } = {}): Promise<LocalEntity<T>> {
    const scope = await this.writable();
    if (!scope.blobs) throw new TypeError('Attaching media needs "blobs"');
    const blob = `${scope.prefix}upload|${uuid()}`;
    await scope.blobs.put(blob, bytes);
    try {
      return await this.update(key, { [attribute]: { __upload: { blob, kind: options.kind ?? 'picture', contentType: options.contentType } } } as unknown as Partial<T>);
    } catch (error) { await scope.blobs.remove(blob); throw error; }
  }

  // ---- internals ----------------------------------------------------------------------------------------

  private async storage(): Promise<IdentityScope> {
    if (this.config.mode === 'none') throw new FourDOfflineError(`${this.name} is available online only; use the server client`, { reason: 'onlineOnly' });
    return this.offline.storage();
  }
  private async writable(): Promise<IdentityScope> {
    if (this.config.mode !== 'mirror') throw new FourDRejectedError(`${this.name} is read-only locally (mode "${this.config.mode}")`, { reason: 'readOnly' });
    return this.offline.storage();
  }

  private async wire(values: Values): Promise<Values> {
    const uploads = Object.fromEntries(Object.entries(values).filter(([, v]) => isUploadMark(v)));
    const rest = Object.fromEntries(Object.entries(values).filter(([, v]) => !isUploadMark(v)));
    const wire = toWire(rest, await this.offline.client.internals.hydrationInfo(this.name), this.name);
    return { ...(JSON.parse(JSON.stringify(wire)) as Values), ...uploads };
  }

  private comparable(values: Values): Values {
    return Object.fromEntries(Object.entries(values).filter(([n, v]) => !n.startsWith('__') && !isMediaMark(v) && !isUploadMark(v)));
  }

  private async realKey(scope: IdentityScope, key: string): Promise<string> {
    return isTemporary(key) ? (await scope.store.get<string>(scope.aliases, `${this.name}|${key}`)) ?? key : key;
  }

  /** Last operation of the record that has not left the device and that no action depends on. */
  private async mergeable(scope: IdentityScope, key: string): Promise<OutboxOperation | undefined> {
    const operations = await scope.operations();
    const last = operations.filter((o) => o.dataClass === this.name && o.key === key).at(-1);
    if (!last || last.kind === 'action' || !(last.state === 'failed' || (last.state === 'pending'))) return undefined;
    return operations.some((o) => o.kind === 'action' && o.sequence > last.sequence) ? undefined : last;
  }

  private async changed(scope: IdentityScope, key: string): Promise<LocalEntity<T>> {
    this.offline.emit('change', { dataClass: this.name, keys: [key] });
    const record = await scope.record(this.name, key);
    // A synchronization in the background may have replaced the temporary key already.
    return record ? this.entity(record, await scope.operations()) : this.get(key);
  }

  private entity(record: LocalRecord, operations: OutboxOperation[]): LocalEntity<T> {
    const own = operations.filter((o) => o.dataClass === this.name && o.key === record.key);
    return {
      dataClass: this.name, key: record.key, stamp: record.stamp, values: record.values as Partial<T>,
      pending: own.length > 0, conflict: own.some((o) => o.state === 'conflict'),
      stale: this.config.mode === 'cache' && !this.fresh(record.fetchedAt),
    };
  }

  private async cachedGet(scope: IdentityScope, key: string): Promise<LocalEntity<T>> {
    const cached = await scope.record(this.name, key);
    if (cached && this.fresh(cached.fetchedAt)) return this.entity(cached, []);
    try {
      this.requireOnline(await this.offline.online());
      const entity = await this.offline.client.dataclass<Values>(this.name).get(key, this.config.attributes);
      const record: LocalRecord = {
        key: entity.key!, stamp: entity.stamp, timestamp: entity.timestamp,
        values: toLocalValues(entity, this.offline.client.internals.cachedInfo(this.name)), fetchedAt: Date.now(),
      };
      await scope.store.apply([scope.put(this.name, record)]);
      return this.entity(record, []);
    } catch (error) {
      if (error instanceof FourDNotFoundError && cached) await scope.store.apply([scope.drop(this.name, key)]);
      if (cached && this.mayServeStale(error)) return this.entity(cached, []);
      throw error;
    }
  }

  private fresh(at: number): boolean { return Date.now() - at < (this.config.ttlMs ?? 5 * 60_000); }
  private mayServeStale(error: unknown): boolean {
    return this.config.staleWhenOffline !== false && (error instanceof FourDOfflineError || error instanceof FourDNetworkError);
  }
  private requireOnline(online: boolean): void {
    if (!online) throw new FourDOfflineError(`${this.name} is not available offline`, { reason: 'offline' });
  }
}

/** Sorts nulls first, numbers numerically and text by locale; the key breaks ties. */
function comparator(orderBy: string | undefined): (a: LocalRecord, b: LocalRecord) => number {
  const terms = (orderBy ?? '').split(',').map((t) => t.trim()).filter(Boolean).map((t) => {
    const [name = '', direction = 'asc'] = t.split(/\s+/);
    if (!/^(asc|desc)$/i.test(direction)) throw new TypeError(`Invalid sort direction "${direction}"`);
    return { name, sign: direction.toLowerCase() === 'desc' ? -1 : 1 };
  });
  return (a, b) => {
    for (const { name, sign } of terms) {
      const x = a.values[name] ?? null, y = b.values[name] ?? null;
      const order = x === y ? 0 : x === null ? -1 : y === null ? 1
        : typeof x === 'string' && typeof y === 'string' ? x.localeCompare(y) : x < y ? -1 : x > y ? 1 : 0;
      if (order) return order * sign;
    }
    return a.key.localeCompare(b.key, undefined, { numeric: true });
  };
}
