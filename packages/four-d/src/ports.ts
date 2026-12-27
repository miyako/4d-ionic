/** Keychain / Keystore-backed storage. Never back this with localStorage or Preferences. */
export interface SecretStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export type Unsubscribe = () => void;

export interface Connectivity {
  online(): Promise<boolean>;
  onChange(listener: (online: boolean) => void): Unsubscribe;
}

export interface LogEntry {
  method: string;
  /** Path and query option names only; values are never logged. */
  path: string;
  status?: number;
  durationMs: number;
  error?: string;
}

export interface Logger { log(entry: LogEntry): void }
