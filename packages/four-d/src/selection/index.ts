import type { DataClassInfo } from '../catalog';
import type { ClientCore } from '../client/core';
import { Entity } from '../entity';
import type { SelectionEnvelope } from '../protocol';

/** `rest`: one-time result; `entitySet`: page of a server-side set; `local`: offline query result. */
export type SelectionSource = 'rest' | 'entitySet' | 'local';

export class EntitySelection<T = Record<string, unknown>> implements Iterable<Entity<T>> {
  readonly entities: readonly Entity<T>[];
  /** Number of matches on the server, not only on this page. */
  readonly count: number;
  /** Offset of the first entity of this page. */
  readonly first: number;
  /** Next value of the server's global stamp, where exposed. */
  readonly globalStamp?: number;

  constructor(
    core: ClientCore,
    readonly dataClass: string,
    envelope: SelectionEnvelope,
    info: DataClassInfo | undefined,
    readonly source: SelectionSource,
    private readonly reloader?: (options?: { signal?: AbortSignal }) => Promise<EntitySelection<T>>,
  ) {
    this.entities = envelope.__ENTITIES.map((e) => Entity.fromServer<T>(core, dataClass, e, info));
    this.count = envelope.__COUNT;
    this.first = envelope.__FIRST;
    this.globalStamp = envelope.__GlobalStamp;
  }

  get length(): number { return this.entities.length; }
  get hasMore(): boolean { return this.first + this.entities.length < this.count; }
  at(index: number): Entity<T> | undefined { return this.entities.at(index); }
  [Symbol.iterator](): Iterator<Entity<T>> { return this.entities[Symbol.iterator](); }

  /** Runs the same request again and returns a new selection. */
  refresh(options?: { signal?: AbortSignal }): Promise<EntitySelection<T>> {
    if (!this.reloader) throw new TypeError('A function result cannot be refreshed; call the function again');
    return this.reloader(options);
  }

  toJSON(): unknown[] { return this.entities.map((e) => e.toJSON()); }
}
