import type { DataClassInfo } from '../catalog';
import type { EntitySet } from '../entity-set';
import type { RestClient } from './rest';

/** What entities, selections and sets need from their client. Not part of the public API. */
export interface ClientCore {
  readonly rest: RestClient;
  /** Metadata for typed decoding; undefined when the catalog does not expose the class. */
  hydrationInfo(dataClass: string): Promise<DataClassInfo | undefined>;
  /** Same, without I/O. */
  cachedInfo(dataClass: string): DataClassInfo | undefined;
  readonly entitySets: Set<EntitySet>;
}
