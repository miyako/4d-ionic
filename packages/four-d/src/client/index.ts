import { AuthManager } from '../auth/manager';
import type { AuthResult } from '../auth';
import { Catalog, sha256, type CatalogDiff, type DataClassInfo } from '../catalog';
import type { DataClass } from '../dataclass';
import { DataStore, type CatalogOptions } from '../datastore';
import { releaseAllSets, type EntitySet } from '../entity-set';
import { FourDAuthError, FourDCatalogChangedError, FourDNetworkError, FourDSessionLimitError } from '../errors';
import { Emitter } from '../events';
import type { CallOptions, Singleton } from '../functions';
import { MediaClient } from '../media';
import type { Unsubscribe } from '../ports';
import { StateMachine, type ClientState, type SyncProgress } from '../session/state';
import { MemoryCookieStore, PersistentCookieStore } from '../transport/cookies';
import { FetchTransport } from '../transport/fetch';
import { UriBuilder } from '../uri';
import { validateConfig, type FourDConfig } from './config';
import type { ClientCore } from './core';
import { RestClient } from './rest';

export interface FourDEvents {
  state: { state: ClientState; previous: ClientState };
  login: AuthResult;
  logout: undefined;
  sessionExpired: undefined;
  catalogChanged: CatalogDiff & { hash: string; expected: string };
}
export type FourDEventName = keyof FourDEvents;
export type FourDEventListener<K extends FourDEventName = FourDEventName> = (payload: FourDEvents[K]) => void;

/** Lets the offline package decide whether the app may work without the server. */
export interface OfflineHost { canWorkOffline(): Promise<boolean> }

/** One isolated context: a server, an identity, and everything derived from them. */
export class FourDClient {
  /** Stable identifier of server + app + contextId; prefix for persisted data. */
  readonly namespace: string;
  /** Advanced: raw requests that still use the managed session and error mapping. */
  readonly rest: RestClient;
  readonly auth: AuthManager;
  readonly ds: DataStore;
  readonly media: MediaClient;
  private readonly events = new Emitter<FourDEvents>();
  private readonly machine: StateMachine;
  private readonly core: ClientCore;
  private cachedCatalog?: Catalog;
  private catalogRequest?: Promise<Catalog>;
  private catalogEpoch = 0;
  private known?: { hash: string; dataClasses?: Record<string, string> };
  private offline?: OfflineHost;
  private connecting?: Promise<void>;

  constructor(readonly config: Readonly<FourDConfig>) {
    validateConfig(config);
    const uri = new UriBuilder(config.baseUrl, config.restPath);
    this.namespace = sha256([uri.root, config.app?.id ?? '', config.contextId ?? ''].join('\n')).slice(0, 24);
    const transport = config.transport ?? new FetchTransport();
    const session = config.session ?? {};
    const cookies = config.cookieStore
      ?? (session.persist && session.secrets ? new PersistentCookieStore(session.secrets, this.namespace) : new MemoryCookieStore());
    this.rest = new RestClient({
      uri, transport, cookies, logger: config.logger, timeout: config.timeout,
      headers: () => ({ ...(config.locale ? { 'Accept-Language': config.locale } : {}), ...config.auth?.headers?.() }),
    });
    this.machine = new StateMachine((state, previous) => this.events.emit('state', { state, previous }));
    this.core = {
      rest: this.rest,
      entitySets: new Set<EntitySet>(),
      cachedInfo: (name) => this.cachedCatalog?.dataClasses.get(name),
      hydrationInfo: (name) => this.hydrationInfo(name),
    };
    this.known = config.schema;
    this.auth = new AuthManager(this.rest, config.auth, this.machine, session, this.namespace, {
      onLogin: async (result) => { this.dropCatalog(); this.events.emit('login', result); },
      onLogout: async () => { await releaseAllSets(this.core); this.dropCatalog(); this.events.emit('logout', undefined); },
      onExpired: () => { this.events.emit('sessionExpired', undefined); },
    });
    this.auth.platformCookies = transport.cookieMode === 'platform';
    this.ds = new DataStore(this.core, (options) => this.catalog(options));
    this.media = new MediaClient(this.rest);
  }

  get state(): ClientState { return this.machine.current; }

  on<K extends FourDEventName>(event: K, listener: FourDEventListener<K>): Unsubscribe { return this.events.on(event, listener); }

  /**
   * Reaches the server, reuses a stored session or logs in with `session.credentials`, and loads the
   * catalog. Ends in `ready`, `guest`, or `offlineReady` when a local profile allows working offline.
   */
  connect(): Promise<void> {
    return (this.connecting ??= this.open().finally(() => { this.connecting = undefined; }));
  }

  private async open(): Promise<void> {
    if (this.machine.current.status === 'ready' || this.machine.current.status === 'syncing') return;
    this.machine.set({ status: 'probing' });
    try {
      if (!(await this.auth.resume()) && !(await this.auth.loginSilently()) && this.machine.current.status === 'probing') {
        this.machine.set({ status: 'guest' });
      }
      if (this.machine.current.status !== 'pendingVerify') await this.catalog();
    } catch (error) {
      if (error instanceof FourDNetworkError && await this.offline?.canWorkOffline()) {
        const userInfo = await this.auth.storedIdentity();
        this.auth.adoptOffline(userInfo);
        this.machine.set({ status: 'offlineReady', userInfo });
        return;
      }
      if (this.machine.current.status === 'probing') {
        this.machine.set({ status: error instanceof FourDAuthError || error instanceof FourDSessionLimitError ? 'guest' : 'unconfigured' });
      }
      throw error;
    }
  }

  /** Releases server resources but keeps the session, so that the next `connect()` costs no new seat. */
  async disconnect(): Promise<void> {
    await releaseAllSets(this.core);
    this.dropCatalog();
    if (this.machine.current.status !== 'unconfigured') this.machine.set({ status: 'unconfigured' });
  }

  /** Ends this object. The stored session stays usable for a new client. */
  async dispose(): Promise<void> {
    if (this.machine.current.status === 'disposed') return;
    await releaseAllSets(this.core);
    this.machine.set({ status: 'disposed' });
    this.rest.dispose();
    this.events.clear();
  }

  /** Cached per context and login. Emits `catalogChanged` when it differs from the known schema. */
  catalog(options: CatalogOptions = {}): Promise<Catalog> {
    if (this.cachedCatalog && !options.refresh) return Promise.resolve(this.cachedCatalog);
    if (this.catalogRequest && !options.refresh) return this.catalogRequest;
    const epoch = this.catalogEpoch;
    const request = this.rest.json<Record<string, unknown>>(this.rest.uri.catalog('$all'), { signal: options.signal }).then((raw) => {
      const catalog = new Catalog(raw);
      if (epoch !== this.catalogEpoch) return catalog;
      this.cachedCatalog = catalog;
      const known = this.known;
      this.known = { hash: catalog.hash, dataClasses: catalog.dataClassHashes() };
      if (known && known.hash !== catalog.hash) {
        this.events.emit('catalogChanged', { ...catalog.diff(known), hash: catalog.hash, expected: known.hash });
      }
      return catalog;
    }).finally(() => { if (this.catalogRequest === request) this.catalogRequest = undefined; });
    return (this.catalogRequest = request);
  }

  /** Throws when the server's schema differs from the generated one. */
  async assertSchema(schema = this.config.schema): Promise<void> {
    if (!schema) throw new TypeError('No generated schema is configured');
    const catalog = await this.catalog();
    const diff = catalog.diff(schema);
    if (diff.changed) {
      throw new FourDCatalogChangedError(`The server schema changed${diff.dataClasses.length ? `: ${diff.dataClasses.join(', ')}` : ''}`, { response: diff });
    }
  }

  dataclass<T = Record<string, unknown>>(name: string): DataClass<T> { return this.ds.dataclass<T>(name); }
  call<R = unknown>(name: string, args: readonly unknown[] = [], options?: CallOptions): Promise<R> { return this.ds.call<R>(name, args, options); }
  singleton<T = unknown>(name: string): Singleton<T> { return this.ds.singleton<T>(name); }

  /** For the offline package: state changes that only it can decide. */
  readonly lifecycle = {
    attach: (host: OfflineHost): Unsubscribe => { this.offline = host; return () => { if (this.offline === host) this.offline = undefined; }; },
    offline: (): void => {
      if (['ready', 'syncing', 'expired', 'guest'].includes(this.state.status)) this.machine.set({ status: 'offlineReady', userInfo: this.auth.userInfo });
    },
    syncing: (progress?: SyncProgress): void => {
      if (['ready', 'offlineReady', 'syncing'].includes(this.state.status)) this.machine.set({ status: 'syncing', progress });
    },
    online: (): void => {
      if (['offlineReady', 'syncing'].includes(this.state.status)) {
        this.machine.set({ status: 'ready', userInfo: this.auth.userInfo, privileges: this.auth.privileges });
      }
    },
    /** Cached metadata, so decoding works offline. */
    seedCatalog: (raw: Record<string, unknown>): void => { this.cachedCatalog ??= new Catalog(raw); },
  };

  /** Internals for sibling packages. Subject to change without notice. */
  get internals(): ClientCore { return this.core; }

  private dropCatalog(): void { this.catalogEpoch++; this.cachedCatalog = undefined; this.catalogRequest = undefined; }

  private async hydrationInfo(name: string): Promise<DataClassInfo | undefined> {
    return (await this.catalog()).dataClasses.get(name);
  }
}

/** Creates a context. The configuration is validated here; nothing is sent before `connect()`. */
export function createFourD(config: FourDConfig): FourDClient { return new FourDClient(config); }
