import type { ClientCore } from '../client/core';
import type { Entity } from '../entity';
import { EntitySet } from '../entity-set';
import { FourDError, FourDProtocolError } from '../errors';
import { callFunction, type CallOptions } from '../functions';
import { isObject, isSelection } from '../protocol';
import { EntitySelection } from '../selection';
import { andFilter, serializeQuery, toPositional, type QueryOptions, type QueryParams } from './index';

export type ComputeOperation = 'count' | 'sum' | 'average' | 'min' | 'max';
export type EntityPage<T> = EntitySelection<T>;
interface RequestOptions { signal?: AbortSignal }

/** Immutable REST query. Every method returns a new builder; nothing is sent before a terminal call. */
export class QueryBuilder<T = Record<string, unknown>> implements AsyncIterable<Entity<T>> {
  constructor(private readonly core: ClientCore, readonly dataClass: string, readonly options: Readonly<QueryOptions> = {}) {}

  private with(patch: QueryOptions): QueryBuilder<T> { return new QueryBuilder<T>(this.core, this.dataClass, { ...this.options, ...patch }); }

  /** Adds a condition; several conditions are joined with AND. */
  where(filter: string, params: QueryParams = []): QueryBuilder<T> {
    const right = Array.isArray(params) ? { filter, params: [...params] as unknown[] } : toPositional(filter, params as Record<string, unknown>);
    return this.with(andFilter(this.options, right.filter, right.params));
  }
  orderBy(orderBy: string): QueryBuilder<T> { return this.with({ orderBy }); }
  skip(skip: number): QueryBuilder<T> { return this.with({ skip }); }
  top(top: number): QueryBuilder<T> { return this.with({ top }); }
  /** Attribute paths to return; anything else stays unloaded. */
  select(...attributes: string[]): QueryBuilder<T> { return this.with({ attributes }); }
  /** Relations to return inline. */
  expand(...relations: string[]): QueryBuilder<T> { return this.with({ expand: relations }); }

  /** One request, one page. Without `top`, 4D returns 100 entities. */
  async fetch(request: RequestOptions = {}): Promise<EntitySelection<T>> {
    const info = await this.core.hydrationInfo(this.dataClass);
    const envelope = await this.core.rest.json(this.core.rest.uri.dataClass(this.dataClass, {}, serializeQuery(this.options)), request);
    if (!isSelection(envelope)) throw new FourDProtocolError('Unexpected query response', { response: envelope });
    return new EntitySelection<T>(this.core, this.dataClass, envelope, info, 'rest', (o) => this.fetch(o));
  }

  async first(request?: RequestOptions): Promise<Entity<T> | null> { return (await this.top(1).fetch(request)).at(0) ?? null; }

  /** Number of matches, without transferring entities. */
  async count(request?: RequestOptions): Promise<number> {
    const { filter, params } = this.options;
    return (await new QueryBuilder<T>(this.core, this.dataClass, { filter, params, top: 0 }).fetch(request)).count;
  }

  /** Creates a server-side set. The caller must `release()` it; prefer `withEntitySet`. */
  toEntitySet(request?: RequestOptions): Promise<EntitySet<T>> { return EntitySet.create<T>(this.core, this.dataClass, this.options, request); }

  /** Runs `work` with a set that is released afterwards, also on errors. */
  async withEntitySet<R>(work: (set: EntitySet<T>) => Promise<R>, request?: RequestOptions): Promise<R> {
    const set = await this.toEntitySet(request);
    try { return await work(set); } finally { await releaseQuietly(set); }
  }

  /** Pages through a stable server-side set, released when iteration ends, fails or is left early. */
  async *pages(pageSize = 100, request?: RequestOptions): AsyncGenerator<EntityPage<T>, void, undefined> {
    const set = await this.toEntitySet(request);
    try { yield* set.pages(pageSize, request); } finally { await releaseQuietly(set); }
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<Entity<T>, void, undefined> {
    for await (const page of this.pages()) yield* page;
  }

  /** Distinct values of one attribute. */
  distinct<V = unknown>(attribute: keyof T & string, request: RequestOptions = {}): Promise<V[]> {
    const { filter, params } = this.options;
    return this.core.rest.json<V[]>(this.core.rest.uri.dataClass(this.dataClass, { attributes: [attribute] },
      { ...serializeQuery({ filter, params }), $distinct: true }), request);
  }

  /**
   * One statistic. Uses `$compute=$all` because Capacitor's iOS HTTP layer cannot decode the bare number
   * that `$compute=sum` returns.
   */
  async compute(attribute: keyof T & string, operation: ComputeOperation, request: RequestOptions = {}): Promise<number> {
    return (await this.statistics(attribute, request))[operation];
  }

  /** All statistics of one attribute in a single request. */
  async statistics(attribute: keyof T & string, request: RequestOptions = {}): Promise<Record<ComputeOperation, number>> {
    const { filter, params } = this.options;
    const value = await this.core.rest.json<Record<string, Record<ComputeOperation, number>>>(
      this.core.rest.uri.dataClass(this.dataClass, { attributes: [attribute] }, { ...serializeQuery({ filter, params }), $compute: '$all' }), request);
    const result = isObject(value) ? value[attribute] : undefined;
    if (!result) throw new FourDProtocolError('Unexpected compute response', { response: value });
    return result;
  }

  /** Plain rows (`$asArray`). Not available for classes with loaded pictures or blobs; select attributes. */
  rows<R = Record<string, unknown>>(request: RequestOptions = {}): Promise<R[]> {
    return this.core.rest.json<R[]>(this.core.rest.uri.dataClass(this.dataClass, {}, { ...serializeQuery(this.options), $asArray: true }), request);
  }

  /** Calls a selection class function on the matching entities. */
  call<R = unknown>(functionName: string, args: readonly unknown[] = [], options: CallOptions = {}): Promise<R> {
    const { filter, params, orderBy } = this.options;
    return callFunction<R>(this.core, this.core.rest.uri.dataClass(this.dataClass, { call: functionName }, serializeQuery({ filter, params, orderBy })), args, options);
  }
}

/** A failed release must not hide the result or the error of the work itself. */
async function releaseQuietly(set: { release(): Promise<void> }): Promise<void> {
  try { await set.release(); } catch (error) { if (!(error instanceof FourDError)) throw error; }
}
