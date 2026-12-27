import type { Store, StoreMutation } from './store';

export interface SqlStatement { sql: string; params?: (string | number | null)[] }

/** Minimal SQLite access, implemented for Capacitor and for node:sqlite. */
export interface SqlDriver {
  query(sql: string, params?: (string | number | null)[]): Promise<Record<string, unknown>[]>;
  /** Runs all statements in one transaction; rolls back when any of them fails. */
  transaction(statements: SqlStatement[]): Promise<void>;
  close?(): Promise<void>;
}

/** Version of the table layout. Raise it together with an entry in MIGRATIONS. */
export const STORE_SCHEMA_VERSION = 1;

const MIGRATIONS: Record<number, string[]> = {
  1: [
    'CREATE TABLE IF NOT EXISTS four_d_records (collection TEXT NOT NULL, key TEXT NOT NULL, json TEXT NOT NULL, PRIMARY KEY (collection, key)) WITHOUT ROWID',
  ],
};

/**
 * Store on SQLite. The logical tables of the design (context, entity, outbox, blob, sync_cursor,
 * metadata) are collections named `<context>|<identity>|<table>[|<dataclass>]`, so that every row is
 * scoped by context and identity through its primary key.
 */
export class SqliteStore implements Store {
  private ready?: Promise<void>;
  constructor(private readonly driver: SqlDriver) {}

  private open(): Promise<void> {
    return (this.ready ??= this.migrate().catch((error: unknown) => { this.ready = undefined; throw error; }));
  }

  private async migrate(): Promise<void> {
    await this.driver.transaction([{ sql: 'CREATE TABLE IF NOT EXISTS four_d_meta (name TEXT PRIMARY KEY, value TEXT NOT NULL)' }]);
    const [row] = await this.driver.query("SELECT value FROM four_d_meta WHERE name = 'schema'");
    const current = Number(row?.['value'] ?? 0);
    if (current > STORE_SCHEMA_VERSION) throw new Error(`The local database has schema ${current}; this SDK supports ${STORE_SCHEMA_VERSION}`);
    for (let version = current + 1; version <= STORE_SCHEMA_VERSION; version++) {
      await this.driver.transaction([
        ...MIGRATIONS[version]!.map((sql) => ({ sql })),
        { sql: "INSERT OR REPLACE INTO four_d_meta (name, value) VALUES ('schema', ?)", params: [String(version)] },
      ]);
    }
  }

  async get<T>(collection: string, key: string): Promise<T | undefined> {
    await this.open();
    const [row] = await this.driver.query('SELECT json FROM four_d_records WHERE collection = ? AND key = ?', [collection, key]);
    return row ? (JSON.parse(String(row['json'])) as T) : undefined;
  }

  async all<T>(collection: string): Promise<T[]> {
    await this.open();
    const rows = await this.driver.query('SELECT json FROM four_d_records WHERE collection = ? ORDER BY key', [collection]);
    return rows.map((row) => JSON.parse(String(row['json'])) as T);
  }

  async apply(mutations: StoreMutation[]): Promise<void> {
    if (!mutations.length) return;
    await this.open();
    await this.driver.transaction(mutations.map((m): SqlStatement => {
      switch (m.op) {
        case 'put': return { sql: 'INSERT OR REPLACE INTO four_d_records (collection, key, json) VALUES (?, ?, ?)', params: [m.collection, m.key, JSON.stringify(m.value)] };
        case 'delete': return { sql: 'DELETE FROM four_d_records WHERE collection = ? AND key = ?', params: [m.collection, m.key] };
        case 'clear': return { sql: 'DELETE FROM four_d_records WHERE collection = ?', params: [m.collection] };
        case 'clearPrefix': return { sql: 'DELETE FROM four_d_records WHERE substr(collection, 1, ?) = ?', params: [m.prefix.length, m.prefix] };
      }
    }));
  }

  async close(): Promise<void> { await this.driver.close?.(); }
}
