import {
  CompanionClient, FourDProtocolError, sha256, type Entity, type FourDClient, type QueryBuilder,
} from '@miyako/four-d';
import { overlay, type Cursor, type IdentityScope } from './scope';
import type { StoreMutation } from './store';
import type { LocalRecord, OfflineEvents, OfflineScope, SyncReport, Values } from './types';
import { isTemporary, isUploadMark, toLocalValues } from './values';

export interface PullContext {
  client: FourDClient;
  scope: IdentityScope;
  pageSize: number;
  emit<K extends keyof OfflineEvents>(event: K, payload: OfflineEvents[K]): void;
  check(): void;
}
type PullResult = SyncReport['pulled'][string];
const FETCH_BATCH = 50;

/** Brings the local copy of one class up to date. */
export class Puller {
  constructor(private readonly ctx: PullContext) {}

  async pull(dataClass: string, config: OfflineScope): Promise<PullResult> {
    const { client, scope } = this.ctx;
    const info = (await client.catalog()).dataClass(dataClass);
    const params = typeof config.params === 'function' ? config.params(client.auth.userInfo) : config.params;
    // Any change of filter, parameters, attributes or class structure invalidates the cursor.
    const scopeHash = sha256(JSON.stringify([config.filter ?? '', params ?? [], config.attributes ?? null, info.hash]));
    const cursor = await scope.store.get<Cursor>(scope.cursors, dataClass);
    const valid = cursor?.scopeHash === scopeHash;
    const query = client.dataclass(dataClass).query({ filter: config.filter, params, attributes: config.attributes });
    const key = info.keys[0];
    if (!key) throw new FourDProtocolError(`${dataClass} has no key attribute`);

    const changes = await this.usesChanges(dataClass, config);
    let result: PullResult | undefined;
    if (changes && valid && cursor.cursor !== undefined) result = await this.fromChanges(dataClass, query, key, cursor);
    if (!result) {
      // The baseline is read before the snapshot: changes made meanwhile are then seen twice, never missed.
      const baseline = changes ? await new CompanionClient(client).changes(null, { dataClasses: [dataClass] }) : undefined;
      result = config.strategy === 'full' || !valid ? await this.full(dataClass, query, key) : await this.byStamp(dataClass, query, key);
      await scope.store.apply([this.cursor(dataClass, { scopeHash, strategy: result.strategy, cursor: baseline?.cursor, epoch: baseline?.epoch, updatedAt: Date.now() })]);
    }
    if (config.media?.length) await this.media(dataClass, config.media);
    return result;
  }

  private cursor(dataClass: string, value: Cursor): StoreMutation { return { op: 'put', collection: this.ctx.scope.cursors, key: dataClass, value }; }

  private async usesChanges(dataClass: string, config: OfflineScope): Promise<boolean> {
    if (config.strategy !== 'changes' && (config.strategy ?? 'auto') !== 'auto') return false;
    const companion = new CompanionClient(this.ctx.client);
    const covered = (await companion.isAvailable()) && (await companion.changes(null, { dataClasses: [dataClass] })).covered.includes(dataClass);
    if (!covered && config.strategy === 'changes') {
      throw new FourDProtocolError(`The companion change log does not cover ${dataClass} for this user`, { reason: 'changesNotCovered' });
    }
    return covered;
  }

  private async full(dataClass: string, query: QueryBuilder<Values>, key: string): Promise<PullResult> {
    const seen = new Set<string>();
    for await (const page of query.orderBy(`${key} asc`).pages(this.ctx.pageSize)) {
      this.ctx.check();
      await this.store(dataClass, page.entities);
      for (const entity of page) seen.add(entity.key!);
      this.ctx.emit('progress', { phase: 'pull', dataClass, done: seen.size, total: page.count });
    }
    return { strategy: 'full', updated: seen.size, removed: await this.retain(dataClass, seen) };
  }

  /**
   * Tier 2 without a companion. Lists only keys and stamps, then loads what differs. `__GlobalStamp` is not
   * used as a cursor: a transaction may commit a lower value after a higher one was read.
   */
  private async byStamp(dataClass: string, query: QueryBuilder<Values>, key: string): Promise<PullResult> {
    const local = new Map((await this.ctx.scope.records(dataClass)).map((r) => [r.key, r]));
    const seen = new Set<string>();
    const wanted: string[] = [];
    for await (const page of query.select(key).orderBy(`${key} asc`).pages(1000)) {
      this.ctx.check();
      for (const entity of page) {
        seen.add(entity.key!);
        const mine = local.get(entity.key!);
        // The timestamp also differs when a record was deleted and created again with the same key.
        if (!mine?.server || mine.stamp !== entity.stamp || mine.timestamp !== entity.timestamp) wanted.push(entity.key!);
      }
    }
    await this.load(dataClass, query, key, wanted);
    return { strategy: 'stamp', updated: wanted.length, removed: await this.retain(dataClass, seen) };
  }

  /** Tier 3. Returns undefined when the server asks for a reset. */
  private async fromChanges(dataClass: string, query: QueryBuilder<Values>, key: string, cursor: Cursor): Promise<PullResult | undefined> {
    const { scope } = this.ctx;
    const companion = new CompanionClient(this.ctx.client);
    const total: PullResult = { strategy: 'changes', updated: 0, removed: 0 };
    let since = cursor.cursor!;
    for (;;) {
      this.ctx.check();
      const batch = await companion.changes(since, { epoch: cursor.epoch, dataClasses: [dataClass], limit: 200 });
      if (batch.reset) return undefined;
      const last = new Map(batch.changes.map((c) => [c.key, c.operation]));
      const deleted = [...last].filter(([, op]) => op === 'delete').map(([k]) => k);
      const upserts = [...last].filter(([, op]) => op !== 'delete').map(([k]) => k);
      const found = await this.load(dataClass, query, key, upserts);
      // Changed records that the filter no longer returns have left the scope.
      const gone = [...deleted, ...upserts.filter((k) => !found.has(k))];
      total.updated += found.size;
      total.removed += await this.remove(dataClass, gone);
      // Written after the page itself: a crash in between repeats the page, which is harmless.
      await scope.store.apply([this.cursor(dataClass, { ...cursor, strategy: 'changes', cursor: batch.cursor, epoch: batch.epoch, updatedAt: Date.now() })]);
      since = batch.cursor;
      if (!batch.hasMore) return total;
    }
  }

  private async load(dataClass: string, query: QueryBuilder<Values>, key: string, keys: string[]): Promise<Set<string>> {
    const found = new Set<string>();
    const numeric = !['string', 'uuid'].includes((await this.ctx.client.catalog()).dataClass(dataClass).attributes.get(key)?.type ?? 'string');
    for (let i = 0; i < keys.length; i += FETCH_BATCH) {
      this.ctx.check();
      const batch = keys.slice(i, i + FETCH_BATCH);
      const page = await query.where(`${key} in :1`, [numeric ? batch.map(Number) : batch]).top(FETCH_BATCH).fetch();
      // "in" may treat @ as a wildcard, so only the requested keys are taken.
      const entities = page.entities.filter((e) => batch.includes(e.key!));
      await this.store(dataClass, entities);
      for (const entity of entities) found.add(entity.key!);
      this.ctx.emit('progress', { phase: 'pull', dataClass, done: found.size, total: keys.length });
    }
    return found;
  }

  /** Stores server versions under pending local changes, which stay visible. */
  private async store(dataClass: string, entities: readonly Entity<Values>[]): Promise<void> {
    if (!entities.length) return;
    const { scope, client } = this.ctx;
    const info = client.internals.cachedInfo(dataClass);
    await scope.exclusive(async () => {
      const operations = (await scope.operations()).filter((o) => o.dataClass === dataClass);
      const now = Date.now();
      await scope.store.apply(entities.map((entity) => {
        const server = toLocalValues(entity, info);
        const { values, deleted } = overlay(server, operations.filter((o) => o.key === entity.key));
        const record: LocalRecord = { key: entity.key!, stamp: entity.stamp, timestamp: entity.timestamp, server, values, deleted: deleted || undefined, fetchedAt: now };
        return scope.put(dataClass, record);
      }));
    });
    this.ctx.emit('change', { dataClass, keys: entities.map((e) => e.key!) });
  }

  private async retain(dataClass: string, seen: Set<string>): Promise<number> {
    return this.remove(dataClass, (await this.ctx.scope.records(dataClass)).filter((r) => !seen.has(r.key)).map((r) => r.key));
  }

  /** Removes records, except those created or changed locally: their fate is decided when they are sent. */
  private async remove(dataClass: string, keys: string[]): Promise<number> {
    if (!keys.length) return 0;
    const { scope } = this.ctx;
    const removed = await scope.exclusive(async () => {
      const busy = new Set((await scope.operations()).filter((o) => o.dataClass === dataClass).map((o) => o.key));
      const existing = new Set((await scope.records(dataClass)).map((r) => r.key));
      const drop = keys.filter((k) => existing.has(k) && !busy.has(k) && !isTemporary(k));
      await scope.store.apply(drop.map((k) => scope.drop(dataClass, k)));
      return drop;
    });
    for (const key of removed) await scope.blobs?.removePrefix(scope.blobKey(dataClass, key, ''));
    if (removed.length) this.ctx.emit('change', { dataClass, keys: removed });
    return removed.length;
  }

  /** Downloads the configured pictures and blobs of records whose stamp changed. */
  private async media(dataClass: string, attributes: string[]): Promise<void> {
    const { scope, client } = this.ctx;
    if (!scope.blobs) throw new TypeError('Caching media needs a BlobStore');
    for (const record of await scope.records(dataClass)) {
      for (const name of attributes) {
        this.ctx.check();
        const key = scope.blobKey(dataClass, record.key, name);
        const known = await scope.meta<{ stamp: number }>(`media|${key}`);
        if (isTemporary(record.key) || isUploadMark(record.values[name]) || known?.stamp === record.stamp) continue;
        const entity = await client.dataclass(dataClass).get(record.key, [name]);
        const content = await entity.media(name)?.load();
        if (content) await scope.blobs.put(key, content.bytes); else await scope.blobs.remove(key);
        await scope.store.apply([scope.putMeta(`media|${key}`, { stamp: entity.stamp, contentType: content?.contentType })]);
      }
    }
  }
}
