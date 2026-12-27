import type { ClientCore } from '../client/core';
import { Entity, encodeValue, type SaveOptions } from '../entity';
import { FourDNotFoundError, FourDProtocolError } from '../errors';
import { callFunction, getParams, type CallOptions } from '../functions';
import { isEntity, type EntityEnvelope } from '../protocol';
import { QueryBuilder, type ComputeOperation, type EntityPage } from '../query/builder';
import { serializeQuery, type QueryOptions, type QueryParams } from '../query';
import { isAddressableKey, type QueryValue } from '../uri';

interface RequestOptions { signal?: AbortSignal }
type Names<T> = (keyof T & string)[];

/** Raw row for `save`: reserved properties identify an existing record. */
export type EntityData<T> = Partial<T> & { __KEY?: string | number; __STAMP?: number };

export interface BatchResult { saved: number; raw: unknown }

export class DataClass<T = Record<string, unknown>> {
  constructor(private readonly core: ClientCore, readonly name: string) {}

  query(options: QueryOptions = {}): QueryBuilder<T> { return new QueryBuilder<T>(this.core, this.name, options); }

  /** Shorthand for `query({filter, params})`. */
  where(filter: string, params: QueryParams = []): QueryBuilder<T> { return this.query({ filter, params }); }

  /** Loads one record. Raises FourDNotFoundError when it does not exist or is not visible to the user. */
  async get(key: string | number, attributes?: Names<T>, options: RequestOptions = {}): Promise<Entity<T>> {
    const info = await this.core.hydrationInfo(this.name);
    if (!isAddressableKey(key)) {
      const found = await this.byKeyFilter(key).select(...(attributes ?? [])).first(options);
      if (!found) throw new FourDNotFoundError(`${this.name} has no record with this key`, { reason: 'entity' });
      return found;
    }
    const envelope = await this.core.rest.json(this.core.rest.uri.dataClass(this.name, { key }, serializeQuery({ attributes })), options);
    if (!isEntity(envelope)) throw new FourDProtocolError('Unexpected entity response', { response: envelope });
    return Entity.fromServer<T>(this.core, this.name, envelope, info);
  }

  /** Unsaved entity. Call `save()` on it. */
  async new(values: Partial<T> = {}): Promise<Entity<T>> {
    return Entity.create<T>(this.core, this.name, values, await this.core.hydrationInfo(this.name));
  }

  /** Creates and saves a record. */
  async create(values: Partial<T>, options: RequestOptions = {}): Promise<Entity<T>> { return (await this.new(values)).save(options); }

  save(entity: Entity<T> | EntityData<T>, options?: SaveOptions): Promise<Entity<T>>;
  save(entities: readonly (Entity<T> | EntityData<T>)[], options?: SaveOptions): Promise<BatchResult>;
  /**
   * Saves one record or a batch. 4D reports only the last row of a batch, so entities in a batch are
   * reloaded afterwards, and new rows must be plain objects because their keys are not returned.
   */
  async save(input: Entity<T> | EntityData<T> | readonly (Entity<T> | EntityData<T>)[], options: SaveOptions = {}): Promise<Entity<T> | BatchResult> {
    if (!Array.isArray(input)) {
      if (input instanceof Entity) return input.save(options);
      const raw = await this.core.rest.json<EntityEnvelope>(this.core.rest.uri.dataClass(this.name, {}, { $method: 'update' }),
        { method: 'POST', body: await this.row(input as EntityData<T>, options), signal: options.signal });
      return Entity.fromServer<T>(this.core, this.name, raw, await this.core.hydrationInfo(this.name));
    }
    const items = input as readonly (Entity<T> | EntityData<T>)[];
    const entities = items.filter((i): i is Entity<T> => i instanceof Entity);
    if (entities.some((e) => e.isNew)) throw new TypeError('Pass new rows of a batch as plain objects');
    const rows = [];
    for (const item of items) {
      if (item instanceof Entity) { if (item.dirty.length) rows.push(item.updatePayload(options.force)); }
      else rows.push(await this.row(item, options));
    }
    if (!rows.length) return { saved: 0, raw: undefined };
    const raw = await this.core.rest.json(this.core.rest.uri.dataClass(this.name, {}, { $method: 'update', $atomic: options.atomic === false ? undefined : true }),
      { method: 'POST', body: rows, signal: options.signal });
    await Promise.all(entities.map((e) => e.reload()));
    return { saved: rows.length, raw };
  }

  /** Deletes without a stamp check; `entity.delete()` compares stamps first. */
  async delete(key: string | number, options: RequestOptions = {}): Promise<void> {
    if (isAddressableKey(key)) {
      await this.core.rest.json(this.core.rest.uri.dataClass(this.name, { key }, { $method: 'delete' }), { method: 'POST', signal: options.signal });
      return;
    }
    const query = this.byKeyFilter(key);
    if (!(await query.count(options))) throw new FourDNotFoundError(`${this.name} has no record with this key`, { reason: 'entity' });
    await this.deleteWhere(query.options.filter!, query.options.params, options);
  }

  /** Deletes every match. The filter is mandatory so that a class is never emptied by accident. */
  async deleteWhere(filter: string, params: QueryParams = [], options: RequestOptions = {}): Promise<void> {
    if (!filter.trim()) throw new TypeError('deleteWhere needs a filter');
    await this.core.rest.json(this.core.rest.uri.dataClass(this.name, {}, { ...serializeQuery({ filter, params }), $method: 'delete' }),
      { method: 'POST', signal: options.signal });
  }

  /** Calls a dataclass function with positional arguments. */
  async call<R = unknown>(functionName: string, args: readonly unknown[] = [], options: CallOptions = {}): Promise<R> {
    return callFunction<R>(this.core, this.core.rest.uri.dataClass(this.name, { call: functionName }, getParams(args, options)), args, options);
  }

  pages(options: QueryOptions & { pageSize?: number; signal?: AbortSignal } = {}): AsyncIterable<EntityPage<T>> {
    const { pageSize, signal, ...query } = options;
    return this.query(query).pages(pageSize, { signal });
  }

  compute(attribute: keyof T & string, operation: ComputeOperation, options: QueryOptions = {}): Promise<number> {
    return this.query(options).compute(attribute, operation);
  }

  /** Raw request with arbitrary REST options, for features without a dedicated method. */
  raw<R = unknown>(query: Record<string, QueryValue>, options: RequestOptions = {}): Promise<R> {
    return this.core.rest.json<R>(this.core.rest.uri.dataClass(this.name, {}, query), options);
  }

  /** Smallest projection that still returns key and stamp. */
  keyProjection(): Names<T> | undefined {
    const key = this.core.cachedInfo(this.name)?.keys[0];
    return key ? [key as keyof T & string] : undefined;
  }

  private byKeyFilter(key: string | number): QueryBuilder<T> {
    const name = this.core.cachedInfo(this.name)?.keys[0];
    if (!name) throw new FourDProtocolError(`The key attribute of ${this.name} is unknown`, { reason: 'unaddressableKey' });
    return this.where(`${name} === :1`, [key]);
  }

  private async row(data: EntityData<T>, options: SaveOptions): Promise<Record<string, unknown>> {
    const info = await this.core.hydrationInfo(this.name);
    if (data.__KEY !== undefined && data.__STAMP === undefined && !options.force) {
      throw new FourDProtocolError('Updating a row needs its __STAMP; without it 4D overwrites silently. Use {force: true} to allow that.', { reason: 'missingStamp' });
    }
    const row: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(data)) {
      if (value === undefined || (name === '__STAMP' && options.force)) continue;
      // 4D ignores unknown names without an error, so a typo would lose data.
      if (info && !name.startsWith('__') && !info.attributes.has(name)) throw new TypeError(`${this.name} has no attribute "${name}"`);
      row[name] = encodeValue(value, info?.attributes.get(name)?.type);
    }
    return row;
  }
}
