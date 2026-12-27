export type StoreMutation =
  | { op: 'put'; collection: string; key: string; value: unknown }
  | { op: 'delete'; collection: string; key: string }
  | { op: 'clear'; collection: string }
  /** Removes every collection whose name starts with `prefix`. */
  | { op: 'clearPrefix'; prefix: string };

/** Durable JSON storage. `apply` MUST be atomic: all mutations are kept, or none. */
export interface Store {
  get<T>(collection: string, key: string): Promise<T | undefined>;
  all<T>(collection: string): Promise<T[]>;
  apply(mutations: StoreMutation[]): Promise<void>;
  close?(): Promise<void>;
}

/** Bytes that belong to records: cached media and pictures waiting for upload. */
export interface BlobStore {
  put(key: string, bytes: Uint8Array): Promise<void>;
  get(key: string): Promise<Uint8Array | undefined>;
  remove(key: string): Promise<void>;
  removePrefix(prefix: string): Promise<void>;
}

/** Volatile store for tests and for sessions that must leave no trace. */
export class MemoryStore implements Store {
  private data = new Map<string, Map<string, string>>();

  async get<T>(collection: string, key: string): Promise<T | undefined> {
    const raw = this.data.get(collection)?.get(key);
    return raw === undefined ? undefined : (JSON.parse(raw) as T);
  }
  async all<T>(collection: string): Promise<T[]> {
    return [...(this.data.get(collection)?.values() ?? [])].map((raw) => JSON.parse(raw) as T);
  }
  async apply(mutations: StoreMutation[]): Promise<void> {
    // Serializing first keeps the call atomic when a value cannot be encoded.
    const encoded = mutations.map((m) => (m.op === 'put' ? JSON.stringify(m.value) : ''));
    mutations.forEach((m, i) => {
      if (m.op === 'put') {
        const rows = this.data.get(m.collection) ?? new Map<string, string>();
        this.data.set(m.collection, rows.set(m.key, encoded[i]!));
      } else if (m.op === 'delete') this.data.get(m.collection)?.delete(m.key);
      else if (m.op === 'clear') this.data.delete(m.collection);
      else for (const name of [...this.data.keys()]) if (name.startsWith(m.prefix)) this.data.delete(name);
    });
  }
}

export class MemoryBlobStore implements BlobStore {
  private data = new Map<string, Uint8Array>();
  async put(key: string, bytes: Uint8Array): Promise<void> { this.data.set(key, bytes.slice()); }
  async get(key: string): Promise<Uint8Array | undefined> { return this.data.get(key)?.slice(); }
  async remove(key: string): Promise<void> { this.data.delete(key); }
  async removePrefix(prefix: string): Promise<void> { for (const k of [...this.data.keys()]) if (k.startsWith(prefix)) this.data.delete(k); }
}
