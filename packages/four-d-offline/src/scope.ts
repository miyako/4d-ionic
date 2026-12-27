import type { BlobStore, Store, StoreMutation } from './store';
import type { LocalRecord, OutboxOperation, Values } from './types';

export interface Cursor { scopeHash: string; cursor?: number; epoch?: string; strategy: string; updatedAt: number }
export interface QueryCache { id: string; keys: string[]; count: number; fetchedAt: number }

/** All storage of one identity in one context. Every key it touches starts with `prefix`. */
export class IdentityScope {
  readonly prefix: string;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(readonly store: Store, readonly blobs: BlobStore | undefined, namespace: string, readonly identityHash: string) {
    this.prefix = `${namespace}|${identityHash}|`;
  }

  /** Runs read-modify-write sections one after another, so that none sees half of another. */
  exclusive<R>(work: () => Promise<R>): Promise<R> {
    const next = this.tail.then(work, work);
    this.tail = next.catch(() => undefined);
    return next;
  }

  entities(dataClass: string): string { return `${this.prefix}entity|${dataClass}`; }
  get outbox(): string { return `${this.prefix}outbox`; }
  get cursors(): string { return `${this.prefix}sync_cursor`; }
  get metadata(): string { return `${this.prefix}metadata`; }
  get aliases(): string { return `${this.prefix}alias`; }
  queries(dataClass: string): string { return `${this.prefix}query|${dataClass}`; }
  blobKey(dataClass: string, key: string, attribute: string): string { return `${this.prefix}${dataClass}|${key}|${attribute}`; }

  record(dataClass: string, key: string): Promise<LocalRecord | undefined> { return this.store.get(this.entities(dataClass), key); }
  records(dataClass: string): Promise<LocalRecord[]> { return this.store.all(this.entities(dataClass)); }
  async operations(): Promise<OutboxOperation[]> {
    return (await this.store.all<OutboxOperation>(this.outbox)).sort((a, b) => a.sequence - b.sequence);
  }
  meta<T>(name: string): Promise<T | undefined> { return this.store.get(this.metadata, name); }

  put(dataClass: string, record: LocalRecord): StoreMutation { return { op: 'put', collection: this.entities(dataClass), key: record.key, value: record }; }
  drop(dataClass: string, key: string): StoreMutation { return { op: 'delete', collection: this.entities(dataClass), key }; }
  putOp(op: OutboxOperation): StoreMutation { return { op: 'put', collection: this.outbox, key: op.id, value: op }; }
  dropOp(op: OutboxOperation): StoreMutation { return { op: 'delete', collection: this.outbox, key: op.id }; }
  putMeta(name: string, value: unknown): StoreMutation { return { op: 'put', collection: this.metadata, key: name, value }; }

  async wipe(): Promise<void> {
    await this.store.apply([{ op: 'clearPrefix', prefix: this.prefix }]);
    await this.blobs?.removePrefix(this.prefix);
  }
}

/** Server values with the pending local changes of one record on top. */
export function overlay(server: Values | undefined, operations: OutboxOperation[]): { values: Values; deleted: boolean } {
  const values: Values = { ...server };
  let deleted = false;
  for (const op of operations) {
    if (op.kind === 'delete') deleted = true;
    else if (op.kind !== 'action') Object.assign(values, op.payload);
  }
  return { values, deleted };
}
