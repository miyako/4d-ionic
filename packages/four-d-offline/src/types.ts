import type { SyncProgress } from '@miyako/four-d';

export type OfflineMode = 'none' | 'cache' | 'snapshot' | 'mirror';
export type Values = Record<string, unknown>;

export interface ConflictInfo {
  dataClass: string;
  key: string;
  base: Values;
  local: Values;
  /** Null when the record no longer exists on the server. */
  server: Values | null;
  /** Attributes changed on both sides. */
  attributes: string[];
}
/** Returns the values to write, or undefined to leave the conflict to the user. */
export type MergeCallback = (conflict: ConflictInfo) => Values | undefined | Promise<Values | undefined>;
export type ConflictPolicy = 'manual' | 'server-wins' | 'client-wins' | MergeCallback;

export interface OfflineScope {
  mode: OfflineMode;
  /**
   * 4D filter for the records to keep locally. It limits volume; it is not access control, which only
   * the server can enforce.
   */
  filter?: string;
  params?: unknown[] | ((userInfo: Values | undefined) => unknown[]);
  /** Attributes to keep. Default: all except pictures and blobs behind deferred links. */
  attributes?: string[];
  orderBy?: string;
  /** Cache mode: how long an entry is served without asking the server. Default 5 minutes. */
  ttlMs?: number;
  /** Cache mode: serve expired entries while offline. Default true. */
  staleWhenOffline?: boolean;
  conflict?: ConflictPolicy;
  /**
   * Attribute with a unique index on the server that receives a client-generated value on create. It
   * lets the engine find out whether a create with a lost answer arrived.
   */
  idempotencyAttribute?: string;
  /**
   * `full`: download everything. `stamp`: compare key, stamp and timestamp lists, then fetch differences.
   * `changes`: companion change log. `auto` (default): `changes` where the companion covers the class,
   * otherwise `stamp`.
   */
  strategy?: 'auto' | 'full' | 'stamp' | 'changes';
  /** Picture or blob attributes to keep locally. Needs a BlobStore. */
  media?: string[];
}
export type OfflineProfile = Record<string, OfflineScope>;

export interface ActionParameter { name: string; type?: string; required?: boolean; default?: unknown }
export interface ActionDefinition {
  name: string;
  dataClass?: string;
  /** Only explicitly queueable actions are ever stored for later. Never set it for payments. */
  queueable: boolean;
  /** Repeating the call has no further effect, so it may be retried after a lost answer. */
  idempotent?: boolean;
  parameters: ActionParameter[];
  runWhen?: 'online-only' | 'after-pending' | 'queue';
  /** `companion` runs it through the idempotent action ledger. Default: a class function. */
  via?: 'function' | 'companion';
}

export type OperationKind = 'create' | 'update' | 'delete' | 'action';
export type OperationState = 'pending' | 'sending' | 'unknown' | 'conflict' | 'failed';

export interface OutboxOperation {
  id: string;
  sequence: number;
  kind: OperationKind;
  dataClass?: string;
  key?: string;
  /** Changed attributes, or the parameters of an action, in wire format. */
  payload: Values;
  baseValues?: Values;
  baseStamp?: number;
  state: OperationState;
  attempts: number;
  action?: string;
  error?: { kind?: string; reason?: string; message: string; codes?: number[] };
  conflict?: ConflictInfo & { baseStamp?: number; serverStamp?: number };
  createdAt: number;
}

/** Stored form of a record. */
export interface LocalRecord {
  key: string;
  stamp?: number;
  timestamp?: string;
  /** Values as the user sees them: the server version with local changes on top. */
  values: Values;
  /** Last known server version; absent for records created offline. */
  server?: Values;
  /** Deleted locally, not yet on the server. */
  deleted?: boolean;
  fetchedAt: number;
}

export interface LocalEntity<T = Values> {
  readonly dataClass: string;
  /** Real key, or `tmp:<uuid>` until the server has assigned one. */
  readonly key: string;
  readonly stamp?: number;
  readonly values: Partial<T>;
  readonly pending: boolean;
  readonly conflict: boolean;
  /** Served from an expired cache entry. */
  readonly stale: boolean;
}
export interface LocalSelection<T = Values> { readonly source: 'local'; readonly entities: LocalEntity<T>[]; readonly count: number }

export interface SyncReport {
  pushed: number;
  conflicts: number;
  failed: number;
  unknown: number;
  waiting: number;
  pulled: Record<string, { strategy: 'full' | 'stamp' | 'changes'; updated: number; removed: number }>;
}

export interface OfflineEvents {
  /** Local data of a class changed; `keys` is undefined after bulk changes. */
  change: { dataClass: string; keys?: string[] };
  /** A temporary key was replaced. */
  rekey: { dataClass: string; from: string; to: string };
  outbox: { pending: number };
  conflict: OutboxOperation;
  progress: SyncProgress;
  sync: { report?: SyncReport; error?: unknown };
  drift: { dataClasses: string[] };
}
