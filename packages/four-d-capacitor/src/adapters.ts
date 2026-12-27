import { sha256, type Connectivity, type SecretStore } from '@miyako/four-d';
import type { BlobStore, SqlDriver, SqlStatement } from '@miyako/four-d-offline';
import { fromBase64, toBase64 } from './base64';

interface Handle { remove(): Promise<void> }

export interface NetworkPlugin {
  getStatus(): Promise<{ connected: boolean }>;
  addListener(event: 'networkStatusChange', listener: (status: { connected: boolean }) => void): Promise<Handle>;
}

/** Tells whether the device has a network. The server may still be unreachable. */
export function networkConnectivity(network: NetworkPlugin): Connectivity {
  return {
    online: async () => (await network.getStatus()).connected,
    onChange(listener) {
      let removed = false;
      let last: boolean | undefined;
      const handle = network.addListener('networkStatusChange', ({ connected }) => {
        // iOS repeats the event when only the connection type changes.
        if (!removed && connected !== last) { last = connected; listener(connected); }
      });
      return () => { removed = true; void handle.then((h) => h.remove()); };
    },
  };
}

/** Subset of `@aparajita/capacitor-secure-storage`. */
export interface SecureStoragePlugin {
  get(key: string, convertDate?: boolean, sync?: boolean): Promise<unknown>;
  set(key: string, data: string, convertDate?: boolean, sync?: boolean, access?: number): Promise<void>;
  remove(key: string, sync?: boolean): Promise<boolean>;
}

/** `KeychainAccess.whenUnlockedThisDeviceOnly`: never in backups that are restored to another device. */
const THIS_DEVICE_ONLY = 1;

/** Keychain on iOS, Keystore-encrypted storage on Android. iCloud synchronization is off. */
export function secureSecretStore(plugin: SecureStoragePlugin): SecretStore {
  return {
    async get(key) {
      const value = await plugin.get(key, false, false);
      return typeof value === 'string' ? value : null;
    },
    async set(key, value) { await plugin.set(key, value, false, false, THIS_DEVICE_ONLY); },
    async remove(key) { await plugin.remove(key, false); },
  };
}

type SqlValue = string | number | null;
/** Subset of `CapacitorSQLite` from `@capacitor-community/sqlite`. */
export interface SqlitePlugin {
  createConnection(o: { database: string; version: number; encrypted: boolean; mode: string; readonly: boolean }): Promise<void>;
  closeConnection(o: { database: string; readonly: boolean }): Promise<void>;
  open(o: { database: string; readonly: boolean }): Promise<void>;
  query(o: { database: string; statement: string; values: SqlValue[]; readonly: boolean }): Promise<{ values?: unknown[] }>;
  executeSet(o: { database: string; set: { statement: string; values: SqlValue[] }[]; transaction: boolean; readonly: boolean }): Promise<unknown>;
  execute(o: { database: string; statements: string; transaction: boolean; readonly: boolean }): Promise<unknown>;
  isSecretStored(): Promise<{ result?: boolean }>;
  setEncryptionSecret(o: { passphrase: string }): Promise<void>;
}

/**
 * SQLite driver for the offline store. With `encrypted`, SQLCipher is used with a random passphrase that
 * the plugin keeps in the Keychain / Keystore.
 */
export function capacitorSqliteDriver(plugin: SqlitePlugin, options: { database: string; encrypted?: boolean }): SqlDriver {
  const { database } = options;
  const encrypted = options.encrypted === true;
  let ready: Promise<void> | undefined;
  let tail: Promise<unknown> = Promise.resolve();

  const open = async (): Promise<void> => {
    if (encrypted && !(await plugin.isSecretStored()).result) {
      await plugin.setEncryptionSecret({ passphrase: toBase64(crypto.getRandomValues(new Uint8Array(32))) });
    }
    const connection = { database, version: 1, encrypted, mode: encrypted ? 'secret' : 'no-encryption', readonly: false };
    try { await plugin.createConnection(connection); } catch {
      // After a WebView reload the native side still holds the previous connection.
      await plugin.closeConnection({ database, readonly: false });
      await plugin.createConnection(connection);
    }
    await plugin.open({ database, readonly: false });
  };
  const ensure = () => (ready ??= open().catch((error: unknown) => { ready = undefined; throw error; }));
  /** The plugin has one connection: a query must not run inside another call's transaction. */
  const queue = <R>(work: () => Promise<R>): Promise<R> => {
    const next = tail.then(ensure).then(work);
    tail = next.catch(() => undefined);
    return next;
  };

  return {
    query: (statement, values = []) => queue(async () => {
      const { values: rows = [] } = await plugin.query({ database, statement, values, readonly: false });
      // On iOS the first row lists the column names.
      const first = rows[0];
      const data = typeof first === 'object' && first !== null && 'ios_columns' in first ? rows.slice(1) : rows;
      return data as Record<string, unknown>[];
    }),
    transaction: (statements: SqlStatement[]) => queue(async () => {
      if (statements.every((s) => !s.params?.length)) {
        await plugin.execute({ database, statements: statements.map((s) => `${s.sql};`).join('\n'), transaction: true, readonly: false });
      } else {
        await plugin.executeSet({ database, set: statements.map((s) => ({ statement: s.sql, values: s.params ?? [] })), transaction: true, readonly: false });
      }
    }),
    close: () => queue(async () => { await plugin.closeConnection({ database, readonly: false }); ready = undefined; }),
  };
}

/** Subset of `@capacitor/filesystem`. */
export interface FilesystemPlugin {
  writeFile(o: { path: string; data: string; directory: 'LIBRARY'; recursive: boolean }): Promise<unknown>;
  readFile(o: { path: string; directory: 'LIBRARY' }): Promise<{ data: string | Blob }>;
  deleteFile(o: { path: string; directory: 'LIBRARY' }): Promise<void>;
  rmdir(o: { path: string; directory: 'LIBRARY'; recursive: boolean }): Promise<void>;
}

/** Keeps media in the app's private directory. File names are hashes, so they reveal no record data. */
export function filesystemBlobStore(plugin: FilesystemPlugin, folder = 'four-d'): BlobStore {
  const directory = 'LIBRARY' as const;
  const path = (key: string) => [folder, ...key.split('|').map((part) => sha256(part).slice(0, 32))].join('/');
  const ignoreMissing = async (work: Promise<unknown>): Promise<void> => {
    try { await work; } catch (error) { if (!/exist|not.?found|no such/i.test(String((error as Error)?.message))) throw error; }
  };
  return {
    async put(key, bytes) { await plugin.writeFile({ path: path(key), data: toBase64(bytes), directory, recursive: true }); },
    async get(key) {
      let data: string | Blob | undefined;
      await ignoreMissing(plugin.readFile({ path: path(key), directory }).then((r) => { data = r.data; }));
      return data === undefined ? undefined : typeof data === 'string' ? fromBase64(data) : new Uint8Array(await data.arrayBuffer());
    },
    remove: (key) => ignoreMissing(plugin.deleteFile({ path: path(key), directory })),
    async removePrefix(prefix) {
      if (!prefix.endsWith('|')) throw new TypeError('A blob prefix must end with "|"');
      await ignoreMissing(plugin.rmdir({ path: path(prefix.slice(0, -1)), directory, recursive: true }));
    },
  };
}
