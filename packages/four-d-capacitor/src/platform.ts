import { Capacitor, CapacitorCookies, CapacitorHttp } from '@capacitor/core';
import {
  FetchTransport, PersistentCookieStore, sha256, type Connectivity, type CookieStore, type HttpTransport, type SecretStore,
} from '@miyako/four-d';
import { browserConnectivity, MemoryBlobStore, MemoryStore, SqliteStore, type BlobStore, type Store } from '@miyako/four-d-offline';
import {
  capacitorSqliteDriver, filesystemBlobStore, networkConnectivity, secureSecretStore,
  type FilesystemPlugin, type NetworkPlugin, type SecureStoragePlugin, type SqlitePlugin,
} from './adapters';
import { CapacitorHttpTransport, type HttpPlugin } from './http';

export interface PlatformPlugins {
  secureStorage?: SecureStoragePlugin;
  sqlite?: SqlitePlugin;
  network?: NetworkPlugin;
  filesystem?: FilesystemPlugin;
}

export interface PlatformOptions {
  databaseName: string;
  /** Encrypts the local database with SQLCipher. The app must enable it in the SQLite plugin's config. */
  encrypted?: boolean;
  /** Separates stored cookies when an app uses several contexts. Create one platform object per context. */
  contextId?: string;
}

/** Platform services for one app. On the web, volatile stores replace the native ones. */
export class FourDCapacitor {
  private constructor(
    readonly transport: HttpTransport,
    /** Undefined on the web, where the browser owns the cookies. */
    readonly cookies: CookieStore | undefined,
    readonly secrets: SecretStore | undefined,
    readonly sqlite: Store,
    readonly blobs: BlobStore,
    readonly connectivity: Connectivity,
    readonly platform: string,
  ) {}

  static async create(options: PlatformOptions, plugins: PlatformPlugins): Promise<FourDCapacitor> {
    const platform = Capacitor.getPlatform();
    if (!Capacitor.isNativePlatform()) {
      return new FourDCapacitor(new FetchTransport(), undefined, undefined, new MemoryStore(), new MemoryBlobStore(),
        plugins.network ? networkConnectivity(plugins.network) : browserConnectivity(), platform);
    }
    const need = <P>(plugin: P | undefined, name: string): P => {
      if (!plugin) throw new TypeError(`FourDCapacitor needs the ${name} plugin`);
      return plugin;
    };
    const secrets = secureSecretStore(need(plugins.secureStorage, 'secure storage'));
    const store = new SqliteStore(capacitorSqliteDriver(need(plugins.sqlite, 'SQLite'), { database: options.databaseName, encrypted: options.encrypted }));
    return new FourDCapacitor(
      new CapacitorHttpTransport({ http: CapacitorHttp as HttpPlugin, cookies: CapacitorCookies, platform }),
      new PersistentCookieStore(secrets, sha256(`${options.databaseName}|${options.contextId ?? ''}`).slice(0, 24)),
      secrets, store,
      plugins.filesystem ? filesystemBlobStore(plugins.filesystem) : new MemoryBlobStore(),
      networkConnectivity(need(plugins.network, 'network')), platform,
    );
  }

  /** Session options that keep the login across app restarts. */
  get session(): { persist: boolean; secrets?: SecretStore } { return this.secrets ? { persist: true, secrets: this.secrets } : { persist: false }; }
}
