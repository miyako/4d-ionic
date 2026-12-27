import type { ClientCore } from '../client/core';
import { FourDError, FourDProtocolError } from '../errors';
import { callFunction, type CallOptions } from '../functions';
import { isSelection, type SelectionEnvelope } from '../protocol';
import { serializeQuery, type QueryOptions } from '../query';
import { EntitySelection } from '../selection';

export type SetOperator = 'AND' | 'OR' | 'EXCEPT' | 'INTERSECT';
interface PageOptions { signal?: AbortSignal }

const idOf = (envelope: SelectionEnvelope): string => {
  const id = envelope.__ENTITYSET?.split('/').pop();
  if (!id) throw new FourDProtocolError('The server returned no entity set', { response: envelope });
  return id;
};

/**
 * Selection cached on the server. It is neither offline storage nor private: any session that knows
 * the ID can read it on 4D 21.2, so treat the ID as a secret and release the set after use.
 */
export class EntitySet<T = Record<string, unknown>> {
  private released = false;

  private constructor(
    private readonly core: ClientCore,
    readonly dataClass: string,
    private setId: string,
    private total: number,
    private readonly options: QueryOptions,
    private readonly recreatable: boolean,
  ) { core.entitySets.add(this as EntitySet<unknown> as EntitySet); }

  static async create<T>(core: ClientCore, dataClass: string, options: QueryOptions, request: PageOptions = {}): Promise<EntitySet<T>> {
    const envelope = await EntitySet.request(core, dataClass, options, request);
    return new EntitySet<T>(core, dataClass, idOf(envelope), envelope.__COUNT, options, true);
  }

  private static async request(core: ClientCore, dataClass: string, options: QueryOptions, request: PageOptions): Promise<SelectionEnvelope> {
    const { filter, params, orderBy, timeout } = options;
    // $top=0 creates the full set without sending any entity.
    const query = { ...serializeQuery({ filter, params, orderBy, timeout, top: 0 }), $method: 'entityset' };
    const envelope = await core.rest.json(core.rest.uri.dataClass(dataClass, {}, query), request);
    if (!isSelection(envelope)) throw new FourDProtocolError('Unexpected entity set response', { response: envelope });
    return envelope;
  }

  get id(): string { return this.setId; }
  get count(): number { return this.total; }
  get isReleased(): boolean { return this.released; }

  /**
   * Reads a page. An expired set is created again from its query, once; rows that changed meanwhile may
   * then have moved between pages.
   */
  async page(skip = 0, top = 100, request: PageOptions = {}): Promise<EntitySelection<T>> {
    const info = await this.core.hydrationInfo(this.dataClass);
    const { attributes, expand } = this.options;
    const read = async () => {
      if (this.released) throw new FourDProtocolError('The entity set was released', { reason: 'released' });
      const url = this.core.rest.uri.dataClass(this.dataClass, { entitySet: this.setId }, serializeQuery({ attributes, expand, skip, top }));
      return this.core.rest.json<SelectionEnvelope>(url, request);
    };
    let envelope: SelectionEnvelope;
    try { envelope = await read(); } catch (error) {
      if (!(error instanceof FourDError) || error.reason !== 'entitySet' || !this.recreatable) throw error;
      const fresh = await EntitySet.request(this.core, this.dataClass, this.options, request);
      this.setId = idOf(fresh);
      this.total = fresh.__COUNT;
      envelope = await read();
    }
    return new EntitySelection<T>(this.core, this.dataClass, envelope, info, 'entitySet', (o) => this.page(skip, top, o));
  }

  async *pages(pageSize = 100, request: PageOptions = {}): AsyncGenerator<EntitySelection<T>, void, undefined> {
    if (!Number.isInteger(pageSize) || pageSize < 1) throw new RangeError('pageSize must be a positive integer');
    const start = this.options.skip ?? 0;
    const end = Math.min(this.total, this.options.top === undefined ? Infinity : start + this.options.top);
    for (let at = start; at < end; at += pageSize) {
      const page = await this.page(at, Math.min(pageSize, end - at), request);
      if (!page.length) return;
      yield page;
    }
  }

  /** Calls a selection class function on the whole set. */
  call<R = unknown>(functionName: string, args: readonly unknown[] = [], options: CallOptions = {}): Promise<R> {
    return callFunction<R>(this.core, this.core.rest.uri.dataClass(this.dataClass, { call: functionName, entitySet: this.setId }), args, options);
  }

  /** Combines two sets of the same dataclass into a new one, which must be released too. */
  async combine(other: EntitySet<T>, operator: SetOperator): Promise<EntitySet<T>> {
    if (other.dataClass !== this.dataClass) throw new TypeError('Entity sets of different dataclasses cannot be combined');
    const url = this.core.rest.uri.dataClass(this.dataClass, { entitySet: this.setId },
      { $logicOperator: operator, $otherCollection: other.id, $method: 'entityset', $top: 0 });
    const envelope = await this.core.rest.json<SelectionEnvelope>(url);
    return new EntitySet<T>(this.core, this.dataClass, idOf(envelope), envelope.__COUNT, { attributes: this.options.attributes, expand: this.options.expand }, false);
  }

  /** Frees the server memory. Safe to call twice; a set that already expired counts as released. */
  async release(): Promise<void> {
    if (this.released) return;
    this.released = true;
    this.core.entitySets.delete(this as EntitySet<unknown> as EntitySet);
    await releaseSets(this.core, [this.setId]);
  }

  /** Marks the set as gone without a request, after the server session ended. */
  abandon(): void { this.released = true; this.core.entitySets.delete(this as EntitySet<unknown> as EntitySet); }
}

/** `POST /rest/$entityset/$release` with the IDs as body. Unknown IDs are ignored by the server. */
export async function releaseSets(core: ClientCore, ids: string[]): Promise<void> {
  if (ids.length) await core.rest.json(core.rest.uri.releaseEntitySets(), { method: 'POST', body: ids, authenticated: false });
}

/** Best-effort release of everything still open, e.g. before logout. */
export async function releaseAllSets(core: ClientCore): Promise<void> {
  const sets = [...core.entitySets];
  for (const set of sets) set.abandon();
  try { await releaseSets(core, sets.map((s) => s.id)); } catch (error) { if (!(error instanceof FourDError)) throw error; }
}
