import type { DataClassInfo } from '../catalog';
import type { ClientCore } from '../client/core';
import { DataClass } from '../dataclass';
import { FourDConflictError, FourDError, FourDNotFoundError, FourDProtocolError } from '../errors';
import { callFunction, getParams, type CallOptions } from '../functions';
import { MediaResource, UploadRef } from '../media';
import { isDeferred, isEntity, isObject, isReserved, isSelection, normalizeDate, type EntityEnvelope } from '../protocol';
import { EntitySelection } from '../selection';

export interface SaveOptions {
  /** Overwrite without a stamp check. Concurrent changes are lost. */
  force?: boolean;
  /** For arrays: all rows or none. Default true. */
  atomic?: boolean;
  signal?: AbortSignal;
}

export type EntityLifecycle = 'new' | 'clean' | 'dirty' | 'deleted';

/** Relation that was not loaded. `key` is known for N->1 relations only. */
export class DeferredRelation {
  constructor(readonly key: string | undefined) {}
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

/** Encodes an attribute value for `$method=update`. */
export function encodeValue(value: unknown, type?: string): unknown {
  if (value instanceof Date) {
    return type === 'date' ? `${pad(value.getFullYear(), 4)}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}` : value.toISOString();
  }
  if (value instanceof Entity) {
    if (value.key === undefined) throw new TypeError('Save the related entity before assigning it');
    return { __KEY: value.key };
  }
  if (value instanceof DeferredRelation) return value.key === undefined ? undefined : { __KEY: value.key };
  if (value instanceof UploadRef) return value.toJSON();
  if (value instanceof MediaResource || value instanceof EntitySelection) {
    throw new TypeError('Loaded media and to-many relations cannot be written back; upload new content instead');
  }
  return value;
}

/** One record with its server metadata and local changes. */
export class Entity<T = Record<string, unknown>> {
  private attributes = new Map<string, unknown>();
  private originals = new Map<string, unknown>();
  private deleted = false;
  key: string | undefined;
  stamp: number | undefined;
  timestamp: string | undefined;
  uri: string | undefined;

  private constructor(private readonly core: ClientCore, readonly dataClass: string, private info: DataClassInfo | undefined) {}

  static fromServer<T>(core: ClientCore, dataClass: string, envelope: EntityEnvelope, info: DataClassInfo | undefined): Entity<T> {
    const entity = new Entity<T>(core, dataClass, info);
    entity.absorb(envelope);
    return entity;
  }

  static create<T>(core: ClientCore, dataClass: string, values: Partial<T>, info: DataClassInfo | undefined): Entity<T> {
    const entity = new Entity<T>(core, dataClass, info);
    entity.patch(values);
    return entity;
  }

  get state(): EntityLifecycle {
    return this.deleted ? 'deleted' : this.key === undefined ? 'new' : this.originals.size ? 'dirty' : 'clean';
  }
  get isNew(): boolean { return this.key === undefined; }
  /** Names of locally changed attributes. */
  get dirty(): string[] { return [...this.originals.keys()]; }
  get loaded(): string[] { return [...this.attributes.keys()]; }

  /** Current value; undefined when the attribute was not part of the projection. */
  get<K extends keyof T & string>(name: K): T[K] { return this.attributes.get(name) as T[K]; }

  set<K extends keyof T & string>(name: K, value: T[K]): this {
    if (this.deleted) throw new FourDNotFoundError('The entity was deleted', { reason: 'entity' });
    const attribute = this.info?.attributes.get(name);
    if (this.info && !attribute) throw new TypeError(`${this.dataClass} has no attribute "${name}"`);
    if (attribute?.readOnly) throw new TypeError(`${this.dataClass}.${name} is read-only`);
    const before = this.originals.has(name) ? this.originals.get(name) : this.attributes.get(name);
    if (Object.is(before, value) && (value === null || typeof value !== 'object')) this.originals.delete(name);
    else if (!this.originals.has(name)) this.originals.set(name, this.attributes.get(name));
    this.attributes.set(name, value);
    return this;
  }

  patch(values: Partial<T>): this {
    for (const [name, value] of Object.entries(values)) {
      if (value !== undefined) this.set(name as keyof T & string, value as T[keyof T & string]);
    }
    return this;
  }

  /** Drops local changes. */
  revert(): this {
    for (const [name, value] of this.originals) {
      if (value === undefined) this.attributes.delete(name); else this.attributes.set(name, value);
    }
    this.originals.clear();
    return this;
  }

  /** Value before local changes. */
  original<K extends keyof T & string>(name: K): T[K] {
    return (this.originals.has(name) ? this.originals.get(name) : this.attributes.get(name)) as T[K];
  }

  /** Plain copy of the loaded attributes. */
  values(): Partial<T> { return Object.fromEntries(this.attributes) as Partial<T>; }

  toJSON(): Record<string, unknown> { return { __KEY: this.key, __STAMP: this.stamp, ...this.values() }; }

  /** Changed attributes in wire format. */
  dirtyPayload(): Record<string, unknown> {
    return Object.fromEntries(this.dirty.map((n) => [n, encodeValue(this.attributes.get(n), this.info?.attributes.get(n)?.type)]));
  }

  /** Update body including the stamp, which makes 4D reject a concurrent change. */
  updatePayload(force = false): Record<string, unknown> {
    if (this.key === undefined) return this.dirtyPayload();
    if (this.stamp === undefined && !force) {
      throw new FourDProtocolError('This entity has no stamp; reload it or save with {force: true}', { reason: 'missingStamp' });
    }
    return { __KEY: this.key, ...(force ? {} : { __STAMP: this.stamp }), ...this.dirtyPayload() };
  }

  /** Writes the changed attributes. A stale stamp raises FourDConflictError and changes nothing. */
  async save(options: SaveOptions = {}): Promise<this> {
    if (this.deleted) throw new FourDNotFoundError('The entity was deleted', { reason: 'entity' });
    if (!this.isNew && !this.originals.size) return this;
    const sent = new Map(this.dirty.map((n) => [n, this.attributes.get(n)]));
    const url = this.core.rest.uri.dataClass(this.dataClass, {}, { $method: 'update' });
    const answer = await this.core.rest.json<EntityEnvelope>(url, { method: 'POST', body: this.updatePayload(options.force), signal: options.signal });
    if (!isEntity(answer)) throw new FourDProtocolError('The update returned no entity', { response: answer });
    // Edits made while the request was running stay dirty on top of the saved values.
    const later = [...this.attributes].filter(([n, v]) => this.originals.has(n) && !(sent.has(n) && Object.is(sent.get(n), v)));
    this.originals.clear();
    this.absorb(answer, true);
    for (const [name, value] of later) {
      this.originals.set(name, this.attributes.get(name));
      this.attributes.set(name, value);
    }
    return this;
  }

  /** Fetches the current server version. Discards local changes. */
  async reload(options: { signal?: AbortSignal } = {}): Promise<this> {
    const names = [...this.attributes].filter(([n]) => this.info?.attributes.get(n)?.kind !== 'relatedEntities').map(([n]) => n);
    const fresh = await this.owner.get(this.requireKey(), names.length ? names as (keyof T & string)[] : undefined, options);
    this.attributes = fresh.attributes;
    this.originals.clear();
    this.stamp = fresh.stamp;
    this.timestamp = fresh.timestamp;
    return this;
  }

  /**
   * Deletes the record. REST deletion ignores stamps, so the stamp is compared just before. A change made
   * between the two requests is not detected.
   */
  async delete(options: { force?: boolean; signal?: AbortSignal } = {}): Promise<void> {
    const key = this.requireKey();
    if (!options.force) {
      const current = await this.owner.get(key, this.owner.keyProjection(), options);
      if (this.stamp !== undefined && current.stamp !== this.stamp) {
        throw new FourDConflictError('The record was changed on the server', { reason: 'staleStamp', response: current.toJSON() });
      }
    }
    await this.owner.delete(key, options);
    this.deleted = true;
  }

  /** Access to a relation, loaded or not. */
  relation<R = Record<string, unknown>>(name: string): Relation<R> { return new Relation<R>(this.core, this as Entity<unknown> as Entity, name, this.info); }

  /** Picture or blob; null when empty, undefined when not part of the projection. */
  media(name: keyof T & string): MediaResource | null | undefined {
    const value = this.attributes.get(name);
    if (value === undefined || value === null || value instanceof MediaResource) return value as MediaResource | null | undefined;
    throw new TypeError(`${this.dataClass}.${name} holds no server media`);
  }

  /** Calls an entity class function. Unsaved changes are not visible to it. */
  async call<R = unknown>(functionName: string, args: readonly unknown[] = [], options: CallOptions = {}): Promise<R> {
    const url = this.core.rest.uri.dataClass(this.dataClass, { key: this.requireKey(), call: functionName }, getParams(args, options));
    return callFunction<R>(this.core, url, args, options);
  }

  private get owner(): DataClass<T> { return new DataClass<T>(this.core, this.dataClass); }

  private requireKey(): string {
    if (this.key === undefined) throw new FourDNotFoundError('The entity is not saved yet', { reason: 'entity' });
    return this.key;
  }

  private absorb(envelope: EntityEnvelope, updateResponse = false): void {
    if (envelope.__KEY !== undefined) this.key = String(envelope.__KEY);
    if (envelope.__STAMP !== undefined) this.stamp = envelope.__STAMP;
    if (envelope.__TIMESTAMP !== undefined) this.timestamp = envelope.__TIMESTAMP;
    if (envelope.uri !== undefined) this.uri = envelope.uri;
    // Update responses leave null attributes out, so a missing one has become null.
    if (updateResponse) for (const name of this.attributes.keys()) if (!(name in envelope)) this.attributes.set(name, null);
    for (const [name, value] of Object.entries(envelope)) {
      if (!isReserved(name)) this.attributes.set(name, this.decode(name, value));
    }
  }

  private decode(name: string, value: unknown): unknown {
    const attribute = this.info?.attributes.get(name);
    if (isDeferred(value)) {
      const media = attribute ? ['image', 'blob'].includes(attribute.type) : value.__deferred.image === true || /[?&]\$binary=true/.test(value.__deferred.uri);
      if (media) return new MediaResource(this.core.rest, value.__deferred.uri, value.__deferred);
      return new DeferredRelation(value.__deferred.__KEY);
    }
    const related = attribute?.relatedDataClass;
    if (related && isSelection(value)) return new EntitySelection(this.core, related, value, this.core.cachedInfo(related), 'rest');
    if (related && isEntity(value)) return Entity.fromServer(this.core, related, value, this.core.cachedInfo(related));
    if (related && isObject(value)) return new DeferredRelation(undefined);
    return attribute?.type === 'date' ? normalizeDate(value) : value;
  }
}

/** Relation of one entity. `load()` returns an entity for N->1 and a selection for 1->N relations. */
export class Relation<R = Record<string, unknown>> {
  constructor(private readonly core: ClientCore, private readonly source: Entity, readonly name: string, private readonly info: DataClassInfo | undefined) {}

  get value(): Entity<R> | EntitySelection<R> | null | undefined {
    const value = this.source.get(this.name);
    return value instanceof DeferredRelation ? undefined : (value as Entity<R> | EntitySelection<R> | null | undefined);
  }
  get isLoaded(): boolean { return this.value !== undefined; }
  get key(): string | undefined {
    const value: unknown = this.source.get(this.name);
    return value instanceof DeferredRelation || value instanceof Entity ? value.key : undefined;
  }

  /** Entities behind a 1->N relation, as an ordinary query. */
  query() {
    const { attribute, target } = this.describe();
    if (attribute.kind !== 'relatedEntities' || !attribute.inverseName) throw new TypeError(`"${this.name}" is not a to-many relation`);
    const pk = this.info?.keys[0];
    if (!pk || this.source.key === undefined) throw new FourDProtocolError('The related key is unknown', { reason: 'relation' });
    return new DataClass<R>(this.core, target).query({ filter: `${attribute.inverseName}.${pk} = :1`, params: [this.source.get(pk) ?? this.source.key] });
  }

  async load(options: { attributes?: string[]; signal?: AbortSignal } = {}): Promise<Entity<R> | EntitySelection<R> | null> {
    if (!this.info) await this.core.hydrationInfo(this.source.dataClass);
    const { attribute, target } = this.describe();
    await this.core.hydrationInfo(target);
    if (attribute.kind === 'relatedEntities') {
      const query = this.query();
      return (options.attributes ? query.select(...options.attributes) : query).fetch(options);
    }
    const value = this.value;
    if (value !== undefined) return value;
    let key = this.key;
    if (key === undefined) {
      if (this.source.key === undefined) return null;
      // The relation was not in the projection: ask for its key only.
      const probe = await new DataClass<Record<string, unknown>>(this.core, this.source.dataClass).get(this.source.key, [this.name], options);
      const found: unknown = probe.get(this.name);
      if (found === null || found === undefined) return null;
      key = found instanceof DeferredRelation || found instanceof Entity ? found.key : undefined;
      if (key === undefined) return null;
    }
    try {
      return await new DataClass<R>(this.core, target).get(key, options.attributes as (keyof R & string)[] | undefined, options);
    } catch (error) {
      if (error instanceof FourDError && error.kind === 'notFound') return null;
      throw error;
    }
  }

  private describe() {
    const attribute = (this.info ?? this.core.cachedInfo(this.source.dataClass))?.attributes.get(this.name);
    if (!attribute?.relatedDataClass) throw new TypeError(`${this.source.dataClass}.${this.name} is not a relation`);
    return { attribute, target: attribute.relatedDataClass };
  }
}
