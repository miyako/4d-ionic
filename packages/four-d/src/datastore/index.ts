import type { Catalog, CatalogDiff } from '../catalog';
import type { ClientCore } from '../client/core';
import { DataClass } from '../dataclass';
import { callFunction, getParams, Singleton, type CallOptions } from '../functions';

export interface CatalogOptions {
  /** Ask the server even when a copy is cached. */
  refresh?: boolean;
  signal?: AbortSignal;
}

/** The exposed datastore of one context. */
export class DataStore {
  constructor(private readonly core: ClientCore, private readonly loadCatalog: (options?: CatalogOptions) => Promise<Catalog>) {}

  catalog(options?: CatalogOptions): Promise<Catalog> { return this.loadCatalog(options); }

  /** Catalog entry of one dataclass as sent by the server, without caching. */
  catalogOf(dataClass: string): Promise<unknown> { return this.core.rest.json(this.core.rest.uri.catalog(dataClass)); }

  dataclass<T = Record<string, unknown>>(name: string): DataClass<T> { return new DataClass<T>(this.core, name); }

  call<R = unknown>(functionName: string, args: readonly unknown[] = [], options: CallOptions = {}): Promise<R> {
    return callFunction<R>(this.core, this.core.rest.uri.catalog(functionName, getParams(args, options)), args, options);
  }

  singleton<T = unknown>(name: string): Singleton<T> { return new Singleton<T>(this.core, name); }
}

export type { CatalogDiff };
