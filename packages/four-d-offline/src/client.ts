import {
  CompanionClient, defaultIdentity, Emitter, FourDCancelledError, FourDCatalogChangedError, FourDError, FourDNetworkError, FourDOfflineError,
  FourDRejectedError, sha256, type Connectivity, type FourDClient, type LogoutOptions, type Unsubscribe,
} from '@miyako/four-d';
import { OfflineDataClass } from './dataclass';
import { Puller } from './pull';
import { callAction, Pusher } from './push';
import { IdentityScope, overlay } from './scope';
import type { BlobStore, Store, StoreMutation } from './store';
import type { ActionDefinition, OfflineEvents, OfflineProfile, OfflineScope, OutboxOperation, SyncReport, Values } from './types';
import { isTemporary, mentions } from './values';

export interface OfflineOptions {
  client: FourDClient;
  store: Store;
  connectivity: Connectivity;
  scopes: OfflineProfile;
  blobs?: BlobStore;
  actions?: ActionDefinition[];
  pageSize?: number;
  /**
   * Synchronize after login or a restored session and when connectivity returns, and send local changes
   * shortly after they are made. Default true.
   */
  autoSync?: boolean;
  /**
   * When the structure of a local class changed on the server: `block` (default) stops synchronization with
   * FourDCatalogChangedError until `acceptCatalog()`; `resync` downloads the affected classes again.
   */
  onCatalogChange?: 'block' | 'resync';
  /** What happens to local data at logout. Default `wipe`; `keep` leaves it for the same user's next login. */
  onLogout?: 'wipe' | 'keep';
}

/** `retry`: send again. `discard`: give up the local change. `local` / `server` / values: settle a conflict. */
export type Resolution = 'retry' | 'discard' | 'local' | 'server' | { values: Values };

interface CatalogMeta { hash: string; dataClasses: Record<string, string> }

export const uuid = (): string => {
  const c = globalThis.crypto;
  if (c.randomUUID) return c.randomUUID();
  const b = c.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
};

/** Local mirror and outbox of one context. Data of different users never mixes. */
export class OfflineClient {
  readonly client: FourDClient;
  readonly scopes: Readonly<OfflineProfile>;
  private readonly events = new Emitter<OfflineEvents>();
  private readonly actionMap: Map<string, ActionDefinition>;
  private readonly subscriptions: Unsubscribe[] = [];
  private current?: { scope: IdentityScope; ready: Promise<void> };
  private syncing?: Promise<SyncReport>;
  private run = 0;
  /** A user was selected whose data has not been synchronized since. */
  private fresh = false;
  private pushTimer?: ReturnType<typeof setTimeout>;
  private closed = false;

  constructor(private readonly options: OfflineOptions) {
    this.client = options.client;
    this.scopes = options.scopes;
    this.actionMap = new Map((options.actions ?? []).map((a) => [a.name, a]));
    for (const action of this.actionMap.values()) {
      if (action.runWhen === 'queue' && !action.queueable) throw new TypeError(`Action "${action.name}" is not queueable`);
    }
    for (const [name, scope] of Object.entries(options.scopes)) {
      if (scope.mode !== 'mirror' && (scope.idempotencyAttribute || scope.conflict)) throw new TypeError(`${name}: conflict handling needs mode "mirror"`);
      if (scope.media?.length && !options.blobs) throw new TypeError(`${name}: caching media needs "blobs"`);
    }
    const { client } = this;
    this.subscriptions.push(
      client.lifecycle.attach({ canWorkOffline: () => this.hasLocalData() }),
      client.auth.guardLogout(async (o) => { if (client.auth.isAuthenticated) { await this.stop(); await this.requireSettled(await this.storage(), o); } }),
      client.auth.beforeSessionEnds(() => this.endIdentity()),
      client.on('login', () => { const before = this.current; this.use(); this.fresh ||= this.current !== before; }),
      // The login event comes before the client is ready to send requests.
      client.on('state', ({ state }) => { if (state.status === 'ready' && this.fresh && !this.syncing && options.autoSync !== false) this.background(); }),
      options.connectivity.onChange((online) => { this.onConnectivity(online); }),
    );
    if (client.auth.isAuthenticated) { this.use(); if (options.autoSync !== false && client.state.status === 'ready') this.background(); }
  }

  on<K extends keyof OfflineEvents>(event: K, listener: (payload: OfflineEvents[K]) => void): Unsubscribe { return this.events.on(event, listener); }
  /** @internal */
  emit<K extends keyof OfflineEvents>(event: K, payload: OfflineEvents[K]): void { this.events.emit(event, payload); }

  online(): Promise<boolean> { return this.options.connectivity.online(); }

  /** Local access to a class according to its mode. */
  dataclass<T = Values>(name: string): OfflineDataClass<T> { return new OfflineDataClass<T>(this, name, this.scopeOf(name)); }

  scopeOf(name: string): OfflineScope {
    const scope = this.options.scopes[name];
    if (!scope) throw new TypeError(`No offline scope is declared for "${name}"`);
    return scope;
  }

  /** @internal Storage of the current user. */
  async storage(): Promise<IdentityScope> {
    if (this.closed) throw new FourDCancelledError('The offline client is closed', { reason: 'disposed' });
    if (!this.current) {
      if (!this.client.auth.isAuthenticated) throw new FourDOfflineError('Log in once before using local data', { reason: 'noIdentity' });
      this.use();
    }
    const { scope, ready } = this.current!;
    await ready;
    return scope;
  }

  // ---- outbox -------------------------------------------------------------------------------------------

  async pending(): Promise<OutboxOperation[]> { return (await this.storage()).operations(); }
  async conflicts(): Promise<OutboxOperation[]> { return (await this.pending()).filter((o) => o.state === 'conflict'); }

  /** Adds an operation together with the local change it describes, in one transaction. */
  async enqueue(scope: IdentityScope, op: Omit<OutboxOperation, 'id' | 'sequence' | 'state' | 'attempts' | 'createdAt'>, mutations: StoreMutation[] = []): Promise<OutboxOperation> {
    const last = (await scope.operations()).at(-1)?.sequence ?? 0;
    const sequence = Math.max(last, (await scope.meta<number>('sequence')) ?? 0) + 1;
    const operation: OutboxOperation = { ...op, id: uuid(), sequence, state: 'pending', attempts: 0, createdAt: Date.now() };
    await scope.store.apply([...mutations, scope.putOp(operation), scope.putMeta('sequence', sequence)]);
    this.emit('outbox', { pending: (await scope.operations()).length });
    this.pushSoon();
    return operation;
  }

  /** Settles a failed, unknown or conflicting operation. */
  async resolve(operationId: string, resolution: Resolution): Promise<void> {
    const scope = await this.storage();
    if (this.syncing) await this.syncing.catch(() => undefined);
    const op = await scope.exclusive(async () => {
      const found = await scope.store.get<OutboxOperation>(scope.outbox, operationId);
      if (!found) throw new FourDRejectedError('The operation is no longer pending', { reason: 'operation' });
      if (resolution === 'discard' || resolution === 'server') { await this.discard(scope, found); return found; }
      if (resolution !== 'retry' && found.state !== 'conflict') throw new TypeError('This operation has no conflict');
      const { conflict } = found;
      if (conflict && resolution !== 'retry') {
        if (conflict.server === null && found.kind === 'update') {
          // The record is gone: writing the local version means creating it again.
          await this.recreate(scope, found, typeof resolution === 'object' ? resolution.values : {});
          return found;
        }
        if (typeof resolution === 'object') found.payload = { ...found.payload, ...resolution.values };
        found.baseStamp = conflict.serverStamp;
        found.baseValues = conflict.server ?? undefined;
      }
      Object.assign(found, { state: 'pending', conflict: undefined, error: undefined });
      await scope.store.apply([scope.putOp(found), ...await this.rebuilt(scope, found, (o) => (o.id === found.id ? found : o))]);
      return found;
    });
    this.emit('outbox', { pending: (await scope.operations()).length });
    if (op.dataClass) this.emit('change', { dataClass: op.dataClass, keys: op.key ? [op.key] : undefined });
  }

  /** Removes an operation. Dropping a create also drops everything that refers to the new record. */
  private async discard(scope: IdentityScope, op: OutboxOperation): Promise<void> {
    const operations = await scope.operations();
    const dropped = new Set([op.id]);
    const mutations: StoreMutation[] = [scope.dropOp(op)];
    if (op.kind === 'create' && isTemporary(op.key)) {
      for (const other of operations) {
        if (other.dataClass === op.dataClass && other.key === op.key) dropped.add(other.id);
        else if (mentions(other.payload, (k) => k === op.key)) {
          mutations.push(scope.putOp({ ...other, state: 'failed', error: { reason: 'dependency', message: `The new ${op.dataClass} it refers to was discarded` } }));
        }
      }
      for (const other of operations) if (dropped.has(other.id) && other.id !== op.id) mutations.push(scope.dropOp(other));
      mutations.push(scope.drop(op.dataClass!, op.key));
    } else mutations.push(...await this.rebuilt(scope, op, (o) => (o.id === op.id ? undefined : o)));
    await scope.store.apply(mutations);
  }

  /** Recomputes the visible values of a record after its operations changed. */
  private async rebuilt(scope: IdentityScope, op: OutboxOperation, map: (o: OutboxOperation) => OutboxOperation | undefined): Promise<StoreMutation[]> {
    if (!op.dataClass || !op.key) return [];
    const record = await scope.record(op.dataClass, op.key);
    if (!record) return [];
    const operations = (await scope.operations()).map(map).filter((o): o is OutboxOperation => o !== undefined && o.dataClass === op.dataClass && o.key === op.key);
    if (op.conflict?.server === null && !operations.length) return [scope.drop(op.dataClass, op.key)];
    const { values, deleted } = overlay(record.server, operations);
    return [scope.put(op.dataClass, { ...record, values, deleted: deleted || undefined })];
  }

  private async recreate(scope: IdentityScope, op: OutboxOperation, extra: Values): Promise<void> {
    const dataClass = op.dataClass!;
    const info = await this.client.internals.hydrationInfo(dataClass);
    const record = await scope.record(dataClass, op.key!);
    const key = `tmp:${uuid()}`;
    const writable = Object.entries({ ...record?.values, ...op.payload, ...extra }).filter(([name, value]) => {
      const a = info?.attributes.get(name);
      return a && !a.readOnly && !a.autoSequence && !name.startsWith('__') && !(typeof value === 'object' && value !== null && '__media' in value);
    });
    const values = Object.fromEntries(writable);
    await scope.store.apply([
      scope.drop(dataClass, op.key!), scope.put(dataClass, { key, values, fetchedAt: Date.now() }),
      scope.putOp({ ...op, kind: 'create', key, payload: values, baseValues: undefined, baseStamp: undefined, state: 'pending', conflict: undefined, error: undefined }),
    ]);
  }

  // ---- actions ------------------------------------------------------------------------------------------

  /**
   * Runs a declared action. Online it returns the result. Offline a queueable action is stored and
   * `{queued}` is returned; any other action fails with FourDOfflineError.
   */
  async runAction(name: string, params: Values = {}, target: { key?: string } = {}): Promise<{ result?: unknown; queued?: OutboxOperation }> {
    const action = this.actionMap.get(name);
    if (!action) throw new TypeError(`Action "${name}" is not declared`);
    for (const p of action.parameters) if (p.required && params[p.name] === undefined && p.default === undefined) throw new TypeError(`Action "${name}" needs "${p.name}"`);
    const when = action.runWhen ?? (action.queueable ? 'after-pending' : 'online-only');
    const scope = await this.storage();
    const key = target.key && isTemporary(target.key) ? (await scope.store.get<string>(scope.aliases, `${action.dataClass}|${target.key}`)) ?? target.key : target.key;
    const online = await this.online();
    if (when !== 'queue' && online) {
      if (when === 'after-pending') await this.push();
      const waiting = when === 'after-pending' && (await scope.operations()).length > 0;
      if (!waiting) {
        if (action.via !== 'companion') return { result: await callAction(this.client, action, params, key) };
        const outcome = await new CompanionClient(this.client).runAction(uuid(), name, params);
        if (!outcome.success) throw new FourDRejectedError(outcome.statusText || 'Action refused', { reason: 'action' });
        return { result: outcome.result };
      }
    }
    if (!action.queueable) throw new FourDOfflineError(`Action "${name}" needs a connection`, { reason: 'onlineOnly' });
    const queued = await scope.exclusive(() => this.enqueue(scope, { kind: 'action', action: name, dataClass: action.dataClass, key, payload: structuredClone(params) }));
    if (online) this.background();
    return { queued };
  }

  // ---- synchronization ----------------------------------------------------------------------------------

  /** Sends pending changes, then refreshes every snapshot and mirror. Concurrent calls share one run. */
  sync(): Promise<SyncReport> { return this.start(true); }
  /** Sends pending changes only. */
  push(): Promise<SyncReport> { return this.start(false); }

  private start(pull: boolean): Promise<SyncReport> {
    if (this.syncing) return pull ? this.syncing.catch(() => undefined).then(() => this.start(true)) : this.syncing;
    const work = this.perform(pull).then(
      (report) => { this.emit('sync', { report }); return report; },
      (error: unknown) => { this.emit('sync', { error }); throw error; },
    ).finally(() => { if (this.syncing === work) this.syncing = undefined; });
    return (this.syncing = work);
  }

  private async perform(pull: boolean): Promise<SyncReport> {
    this.fresh = false;
    const scope = await this.storage();
    const run = this.run;
    const check = () => { if (this.closed || run !== this.run) throw new FourDCancelledError('Synchronization stopped', { reason: 'stopped' }); };
    if (!(await this.online())) { this.client.lifecycle.offline(); throw new FourDOfflineError('No connection', { reason: 'offline' }); }
    const { client } = this;
    client.lifecycle.syncing();
    const report: SyncReport = { pushed: 0, conflicts: 0, failed: 0, unknown: 0, waiting: 0, pulled: {} };
    try {
      // Doubles as reachability test: nothing is marked as sent while the server cannot be reached.
      await this.checkCatalog(scope);
      check();
      const emit = this.emit.bind(this);
      const progress = (p: OfflineEvents['progress']) => { client.lifecycle.syncing(p); this.emit('progress', p); };
      report.pushed = await new Pusher({ client, scope, profile: this.options.scopes, actions: this.actionMap, emit, check })
        .run((done, total) => { progress({ phase: 'push', done, total }); });
      if (pull) {
        const puller = new Puller({ client, scope, pageSize: this.options.pageSize ?? 200, check, emit: (event, payload) => {
          if (event === 'progress') progress(payload as OfflineEvents['progress']); else emit(event, payload);
        } });
        for (const [name, config] of Object.entries(this.options.scopes)) {
          if (config.mode === 'snapshot' || config.mode === 'mirror') report.pulled[name] = await puller.pull(name, config);
        }
        await scope.store.apply([scope.putMeta('lastSync', Date.now())]);
      }
      check();
      for (const op of await scope.operations()) {
        if (op.state === 'conflict') report.conflicts++;
        else if (op.state === 'failed') report.failed++;
        else if (op.state === 'unknown') report.unknown++;
        else report.waiting++;
      }
      client.lifecycle.online();
      return report;
    } catch (error) {
      if (error instanceof FourDNetworkError) client.lifecycle.offline(); else client.lifecycle.online();
      throw error;
    }
  }

  /** Time of the last complete synchronization. */
  async lastSync(): Promise<Date | undefined> {
    const at = await (await this.storage()).meta<number>('lastSync');
    return at === undefined ? undefined : new Date(at);
  }

  private async checkCatalog(scope: IdentityScope): Promise<void> {
    const catalog = await this.client.catalog({ refresh: true });
    const known = await scope.meta<CatalogMeta>('catalog');
    const relevant = known ? catalog.diff(known).dataClasses.filter((n) => n in this.options.scopes) : [];
    if (relevant.length && this.options.onCatalogChange !== 'resync') {
      this.emit('drift', { dataClasses: relevant });
      throw new FourDCatalogChangedError(`The server structure of ${relevant.join(', ')} changed`, { response: { dataClasses: relevant } });
    }
    if (known?.hash !== catalog.hash) await this.storeCatalog(scope);
    if (relevant.length) this.emit('drift', { dataClasses: relevant });
  }

  private async storeCatalog(scope: IdentityScope): Promise<void> {
    const catalog = await this.client.catalog();
    await scope.store.apply([scope.putMeta('catalog', { hash: catalog.hash, dataClasses: catalog.dataClassHashes() }), scope.putMeta('catalogRaw', catalog.raw)]);
  }

  /** Accepts a changed server structure; the next sync downloads the affected classes again. */
  async acceptCatalog(): Promise<void> { await this.storeCatalog(await this.storage()); }

  // ---- lifecycle ----------------------------------------------------------------------------------------

  /** Removes all local data of the current user. Refuses while changes are unsent unless told otherwise. */
  async wipe(options: LogoutOptions = {}): Promise<void> {
    const scope = await this.storage();
    await this.requireSettled(scope, options);
    await this.stop();
    await scope.wipe();
  }

  /** Unsent changes and local records as JSON, e.g. to rescue data before discarding it. */
  async exportPending(): Promise<{ identity: string | undefined; operations: OutboxOperation[] }> {
    return { identity: this.client.auth.identity, operations: await this.pending() };
  }

  async close(): Promise<void> {
    await this.stop();
    this.closed = true;
    for (const off of this.subscriptions.splice(0)) off();
    this.events.clear();
  }

  /** Stops a running synchronization at the next safe point and waits for it. */
  async stop(): Promise<void> {
    clearTimeout(this.pushTimer);
    this.run++;
    await this.syncing?.catch(() => undefined);
  }

  private async requireSettled(scope: IdentityScope, options: LogoutOptions): Promise<void> {
    const operations = await scope.operations();
    if (operations.length && !options.discardPending) {
      throw new FourDRejectedError(`${operations.length} local change(s) were not sent. Synchronize first, or pass {discardPending: true}.`, { reason: 'pendingChanges' });
    }
  }

  private async endIdentity(): Promise<void> {
    if (!this.client.auth.isAuthenticated) return;
    const scope = await this.storage();
    await this.stop();
    if (this.options.onLogout === 'keep') await scope.store.apply([{ op: 'clear', collection: scope.outbox }]);
    else await scope.wipe();
    this.current = undefined;
  }

  /** Selects the storage of the logged-in user. */
  private use(): void {
    const hash = sha256(this.client.auth.identity ?? 'anonymous').slice(0, 24);
    if (this.current?.scope.identityHash === hash) return;
    if (this.current) this.run++;
    const scope = new IdentityScope(this.options.store, this.options.blobs, this.client.namespace, hash);
    const ready = (async () => {
      const raw = await scope.meta<Values>('catalogRaw');
      if (raw) this.client.lifecycle.seedCatalog(raw);
    })();
    ready.catch(() => undefined);
    this.current = { scope, ready };
  }

  /** Offline start is possible for a user who synchronized before on this device. */
  private async hasLocalData(): Promise<boolean> {
    const info = await this.client.auth.storedIdentity();
    if (!info) return false;
    const identity = (this.client.config.session?.identity ?? defaultIdentity)(info) ?? 'anonymous';
    const scope = new IdentityScope(this.options.store, this.options.blobs, this.client.namespace, sha256(identity).slice(0, 24));
    return (await scope.meta('catalog')) !== undefined;
  }

  private onConnectivity(online: boolean): void {
    if (!online) { if (this.current) this.client.lifecycle.offline(); return; }
    if (this.options.autoSync !== false && this.current) this.background();
  }

  /** Sends local changes after a short pause, in which edits of one record collapse into one request. */
  private pushSoon(): void {
    if (this.options.autoSync === false) return;
    clearTimeout(this.pushTimer);
    this.pushTimer = setTimeout(() => {
      const work = async () => {
        // A running synchronization may have passed the new change already.
        await this.syncing?.catch(() => undefined);
        if (!this.closed && this.current && await this.online()) await this.push();
      };
      work().catch((error: unknown) => { if (!(error instanceof FourDError)) throw error; });
    }, 300);
  }

  /** Fire-and-forget sync; the outcome is reported through the `sync` event. */
  background(): void {
    this.sync().catch((error: unknown) => { if (!(error instanceof FourDError)) throw error; });
  }
}

export function createOfflineClient(options: OfflineOptions): OfflineClient { return new OfflineClient(options); }
