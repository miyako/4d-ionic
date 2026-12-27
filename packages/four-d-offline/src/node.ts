import { DatabaseSync } from 'node:sqlite';
import type { SqlDriver, SqlStatement } from './sqlite';

export { SqliteStore } from './sqlite';

/** SQLite driver for Node: tests, scripts and desktop tools. */
export function nodeSqliteDriver(path: string): SqlDriver {
  const db = new DatabaseSync(path);
  return {
    async query(sql, params = []) { return db.prepare(sql).all(...params) as Record<string, unknown>[]; },
    async transaction(statements: SqlStatement[]) {
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const s of statements) db.prepare(s.sql).run(...(s.params ?? []));
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    async close() { db.close(); },
  };
}
