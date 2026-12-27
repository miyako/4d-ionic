/** `FourDCapacitor.create({databaseName})` with the recommended plugins, which must all be installed. */
import { SecureStorage } from '@aparajita/capacitor-secure-storage';
import { CapacitorSQLite } from '@capacitor-community/sqlite';
import { Filesystem } from '@capacitor/filesystem';
import { Network } from '@capacitor/network';
import type { FilesystemPlugin, SecureStoragePlugin, SqlitePlugin } from './adapters';
import { FourDCapacitor as Base, type PlatformOptions, type PlatformPlugins } from './platform';

export const FourDCapacitor = {
  create: (options: PlatformOptions, plugins: PlatformPlugins = {}): Promise<Base> => Base.create(options, {
    network: Network,
    filesystem: Filesystem as unknown as FilesystemPlugin,
    secureStorage: SecureStorage as unknown as SecureStoragePlugin,
    sqlite: CapacitorSQLite as unknown as SqlitePlugin,
    ...plugins,
  }),
};
