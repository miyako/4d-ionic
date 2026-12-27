import {
  CompanionClient, FourDError, type DataClassInfo, type Entity, type FourDClient,
} from '@miyako/four-d';
import type { IdentityScope } from './scope';
import { overlay } from './scope';
import type { StoreMutation } from './store';
import type { ActionDefinition, ConflictInfo, LocalRecord, OfflineEvents, OfflineProfile, OutboxOperation, Values } from './types';
import { isTemporary, isUploadMark, mentions, replaceKey, sameValue, threeWay, toLocalValues } from './values';

export interface PushContext {
  client: FourDClient;
  scope: IdentityScope;
  profile: OfflineProfile;
  actions: Map<string, ActionDefinition>;
  emit<K extends keyof OfflineEvents>(event: K, payload: OfflineEvents[K]): void;
  /** Rejects once the engine must stop, e.g. on logout. */
  check(): void;
}
type EntityOp = OutboxOperation & { dataClass: string; key: string };
type Verdict = 'done' | 'blocked' | 'stop';

const MAX_REBASE = 3;
const describe = (error: unknown): NonNullable<OutboxOperation['error']> => error instanceof FourDError
  ? { kind: error.kind, reason: error.reason, message: error.message, codes: error.serverErrors?.flatMap((e) => e.errCode ?? []) }
  : { message: error instanceof Error ? error.message : String(error) };
const slot = (op: OutboxOperation): string | undefined => (op.dataClass && op.key ? `${op.dataClass}|${op.key}` : undefined);

/** Sends the outbox in order. A blocked operation holds back only what depends on it. */
export class Pusher {
  constructor(private readonly ctx: PushContext) {}

  async run(progress: (done: number, total: number) => void): Promise<number> {
    const { scope } = this.ctx;
    const queue = (await scope.operations()).map((op) => op.id);
    const blocked = new Set<string>();
    let blockedActions = false;
    let pushed = 0;
    for (const [index, id] of queue.entries()) {
      this.ctx.check();
      progress(index, queue.length);
      const op = await scope.store.get<OutboxOperation>(scope.outbox, id);
      if (!op) continue;
      const own = slot(op);
      const waits = (own !== undefined && blocked.has(own))
        || mentions(op.payload, (key) => isTemporary(key))
        // An action may read any record, so it waits for everything before it, and later writes for it.
        || (op.kind === 'action' && blocked.size > 0) || blockedActions;
      const verdict = waits ? 'blocked' : await this.process(op);
      if (verdict === 'done') pushed++;
      else {
        if (own) blocked.add(own);
        if (op.kind === 'action') blockedActions = true;
        if (verdict === 'stop') return pushed;
      }
    }
    progress(queue.length, queue.length);
    return pushed;
  }

  private async process(op: OutboxOperation): Promise<Verdict> {
    if (op.state === 'conflict' || op.state === 'failed') return 'blocked';
    try {
      if (op.state === 'unknown' || op.state === 'sending') {
        const settled = await this.investigate(op);
        if (settled !== 'retry') return settled;
      }
      return await this.send(op);
    } catch (error) {
      return this.interpret(op, error);
    }
  }

  private async mark(op: OutboxOperation, patch: Partial<OutboxOperation>): Promise<void> {
    Object.assign(op, patch);
    await this.ctx.scope.exclusive(() => this.ctx.scope.store.apply([this.ctx.scope.putOp(op)]));
    this.ctx.emit('outbox', { pending: (await this.ctx.scope.operations()).length });
  }

  /** Decides what a failure means for the operation and for the rest of the queue. */
  private async interpret(op: OutboxOperation, error: unknown): Promise<Verdict> {
    if (!(error instanceof FourDError)) { await this.mark(op, { state: 'pending', error: describe(error) }); throw error; }
    if (error.ambiguous) {
      await this.mark(op, { state: 'unknown', error: describe(error) });
      return 'stop';
    }
    if (['auth', 'sessionLimit', 'offline', 'cancelled', 'pendingVerify'].includes(error.kind) && error.reason !== 'forbidden') {
      await this.mark(op, { state: 'pending', error: describe(error) });
      throw error;
    }
    if (error.reason === 'locked') { await this.mark(op, { state: 'pending', error: describe(error) }); return 'blocked'; }
    await this.mark(op, { state: 'failed', error: describe(error) });
    return 'blocked';
  }

  /** Finds out what became of an operation whose answer was lost. */
  private async investigate(op: OutboxOperation): Promise<Verdict | 'retry'> {
    const unresolved = async (): Promise<Verdict> => { if (op.state !== 'unknown') await this.mark(op, { state: 'unknown' }); return 'blocked'; };
    if (op.kind === 'action') {
      const action = this.ctx.actions.get(op.action!);
      return action?.via === 'companion' || action?.idempotent ? 'retry' : unresolved();
    }
    const entityOp = op as EntityOp;
    if (op.kind === 'create') {
      const attribute = this.ctx.profile[entityOp.dataClass]?.idempotencyAttribute;
      const token = attribute ? op.payload[attribute] : undefined;
      if (!attribute || token === undefined || token === null) return unresolved();
      const found = await this.ctx.client.dataclass(entityOp.dataClass).where(`${attribute} === :1`, [token]).first();
      if (!found) return 'retry';
      await this.complete(entityOp, found);
      return 'done';
    }
    const server = await this.fetch(entityOp);
    if (op.kind === 'delete') {
      if (server) return 'retry';
      await this.complete(entityOp, null);
      return 'done';
    }
    if (!server || server.stamp === op.baseStamp) return 'retry';
    const values = toLocalValues(server, await this.info(entityOp.dataClass));
    if (Object.entries(op.payload).every(([n, v]) => sameValue(values[n], v))) {
      await this.complete(entityOp, server);
      return 'done';
    }
    return 'retry';
  }

  private async send(op: OutboxOperation): Promise<Verdict> {
    // Recorded before the request, so a crash from here on is recognised as an unknown outcome.
    await this.mark(op, { state: 'sending', attempts: op.attempts + 1, error: undefined });
    if (op.kind === 'action') return this.sendAction(op);
    const entityOp = op as EntityOp;
    return op.kind === 'create' ? this.sendCreate(entityOp) : op.kind === 'delete' ? this.sendDelete(entityOp) : this.sendUpdate(entityOp);
  }

  private async sendAction(op: OutboxOperation): Promise<Verdict> {
    const action = this.ctx.actions.get(op.action!);
    if (!action) { await this.mark(op, { state: 'failed', error: { message: `Unknown action "${op.action}"` } }); return 'blocked'; }
    if (action.via === 'companion') {
      const outcome = await new CompanionClient(this.ctx.client).runAction(op.id, action.name, op.payload);
      if (!outcome.success) {
        await this.mark(op, { state: 'failed', error: { kind: 'rejected', message: outcome.statusText || 'Action refused' } });
        return 'blocked';
      }
    } else await callAction(this.ctx.client, action, op.payload, op.key);
    await this.ctx.scope.exclusive(() => this.ctx.scope.store.apply([this.ctx.scope.dropOp(op)]));
    return 'done';
  }

  /** Uploads attached media just before the write; upload IDs do not survive for long on the server. */
  private async wire(op: EntityOp): Promise<Values> {
    const out: Values = {};
    for (const [name, value] of Object.entries(op.payload)) {
      if (!isUploadMark(value)) { out[name] = value; continue; }
      const bytes = await this.ctx.scope.blobs?.get(value.__upload.blob);
      if (!bytes) throw new TypeError(`The attached content of ${op.dataClass}.${name} is missing`);
      const options = { contentType: value.__upload.contentType };
      out[name] = value.__upload.kind === 'picture'
        ? await this.ctx.client.media.uploadPicture(bytes, options) : await this.ctx.client.media.uploadBlob(bytes, options);
    }
    return out;
  }

  private async sendCreate(op: EntityOp): Promise<Verdict> {
    const saved = await this.ctx.client.dataclass(op.dataClass).save(await this.wire(op)) as Entity<Values>;
    await this.complete(op, saved);
    return 'done';
  }

  private async sendDelete(op: EntityOp): Promise<Verdict> {
    // REST deletion ignores stamps: compare first. The gap until the delete request stays unprotected.
    const server = await this.fetch(op);
    if (server && op.baseStamp !== undefined && server.stamp !== op.baseStamp) {
      const values = toLocalValues(server, await this.info(op.dataClass));
      const changed = Object.keys(op.baseValues ?? {}).filter((n) => !sameValue(values[n], op.baseValues?.[n]));
      const info: ConflictInfo = { dataClass: op.dataClass, key: op.key, base: op.baseValues ?? {}, local: {}, server: values, attributes: changed };
      const policy = this.ctx.profile[op.dataClass]?.conflict ?? 'manual';
      if (policy === 'server-wins') { await this.complete(op, server); return 'done'; }
      if (policy !== 'client-wins' && changed.length) return this.conflict(op, info, server.stamp);
    }
    if (server) await this.ctx.client.dataclass(op.dataClass).delete(op.key);
    await this.complete(op, null);
    return 'done';
  }

  private async sendUpdate(op: EntityOp): Promise<Verdict> {
    let payload = op.payload;
    let stamp = op.baseStamp;
    for (let round = 0; ; round++) {
      try {
        const body = { ...(await this.wire({ ...op, payload })), __KEY: op.key, __STAMP: stamp };
        await this.complete(op, await this.ctx.client.dataclass(op.dataClass).save(body, { force: stamp === undefined }) as Entity<Values>);
        return 'done';
      } catch (error) {
        if (!(error instanceof FourDError)) throw error;
        const gone = error.kind === 'notFound';
        if (!gone && error.reason !== 'staleStamp') throw error;
        const server = gone ? null : await this.fetch(op);
        const base = op.baseValues ?? {};
        if (!server) return this.conflict(op, { dataClass: op.dataClass, key: op.key, base, local: op.payload, server: null, attributes: Object.keys(op.payload) }, undefined);
        const values = toLocalValues(server, await this.info(op.dataClass));
        const merged = threeWay(base, op.payload, values);
        const info: ConflictInfo = { dataClass: op.dataClass, key: op.key, base, local: op.payload, server: values, attributes: merged.conflicts };
        payload = merged.payload;
        if (merged.conflicts.length) {
          const policy = this.ctx.profile[op.dataClass]?.conflict ?? 'manual';
          if (policy === 'server-wins') payload = Object.fromEntries(Object.entries(payload).filter(([n]) => !merged.conflicts.includes(n)));
          else if (typeof policy === 'function') {
            const resolved = await policy(structuredClone(info));
            if (!resolved) return this.conflict(op, info, server.stamp);
            payload = resolved;
          } else if (policy !== 'client-wins') return this.conflict(op, info, server.stamp);
        }
        if (!Object.keys(payload).length) { await this.complete(op, server); return 'done'; }
        if (round >= MAX_REBASE) return this.conflict(op, info, server.stamp);
        stamp = server.stamp;
      }
    }
  }

  private async conflict(op: EntityOp, info: ConflictInfo, serverStamp: number | undefined): Promise<Verdict> {
    const { scope } = this.ctx;
    await this.mark(op, { state: 'conflict', conflict: { ...info, baseStamp: op.baseStamp, serverStamp } });
    await scope.exclusive(async () => {
      const record = await scope.record(op.dataClass, op.key);
      if (record && info.server) await scope.store.apply([scope.put(op.dataClass, { ...record, server: info.server, stamp: serverStamp })]);
    });
    this.ctx.emit('conflict', op);
    this.ctx.emit('change', { dataClass: op.dataClass, keys: [op.key] });
    return 'blocked';
  }

  /**
   * Removes a finished operation and stores the server's answer in one transaction, including the new
   * key of a created record and every reference to its temporary key.
   */
  private async complete(op: EntityOp, entity: Entity<Values> | null): Promise<void> {
    const { scope } = this.ctx;
    const info = await this.info(op.dataClass);
    const uploads = Object.values(op.payload).filter(isUploadMark).map((m) => m.__upload.blob);
    const realKey = entity?.key ?? op.key;
    const rekeyed = isTemporary(op.key) && realKey !== op.key;
    const touched = new Set([op.dataClass]);
    await scope.exclusive(async () => {
      const remaining = (await scope.operations()).filter((o) => o.id !== op.id);
      const mutations: StoreMutation[] = [scope.dropOp(op)];
      const followers = remaining.filter((o) => o.dataClass === op.dataClass && o.key === op.key);
      const changed = new Set<OutboxOperation>();
      for (const next of followers) {
        next.key = realKey;
        // What this operation wrote is now the state the next one builds on.
        if (entity && next.state === 'pending') next.baseStamp = entity.stamp;
        changed.add(next);
      }
      if (rekeyed) {
        mutations.push(scope.drop(op.dataClass, op.key), { op: 'put', collection: scope.aliases, key: `${op.dataClass}|${op.key}`, value: realKey });
        for (const other of remaining) {
          const numeric = await this.numericTest(other.dataClass);
          for (const field of ['payload', 'baseValues'] as const) {
            if (!other[field] || !mentions(other[field], (k) => k === op.key)) continue;
            other[field] = replaceKey(other[field], op.key, realKey, numeric) as Values;
            changed.add(other);
          }
        }
        for (const dataClass of Object.keys(this.ctx.profile)) {
          const numeric = await this.numericTest(dataClass);
          for (const record of await scope.records(dataClass)) {
            if (record.key === op.key || !mentions(record.values, (k) => k === op.key)) continue;
            mutations.push(scope.put(dataClass, { ...record, values: replaceKey(record.values, op.key, realKey, numeric) as Values }));
            touched.add(dataClass);
          }
        }
      }
      for (const next of changed) mutations.push(scope.putOp(next));
      if (entity && this.ctx.profile[op.dataClass]) {
        const previous = await scope.record(op.dataClass, op.key);
        const server = this.project(op.dataClass, toLocalValues(entity, info));
        const { values, deleted } = overlay(server, followers);
        const record: LocalRecord = { key: realKey, stamp: entity.stamp, timestamp: previous?.timestamp, server, values, deleted: deleted || undefined, fetchedAt: Date.now() };
        // Aliased and computed values are not always part of the answer; the next pull completes them.
        mutations.push(scope.put(op.dataClass, record));
      } else mutations.push(scope.drop(op.dataClass, op.key));
      await scope.store.apply(mutations);
    });
    for (const blob of uploads) await scope.blobs?.remove(blob);
    if (rekeyed) this.ctx.emit('rekey', { dataClass: op.dataClass, from: op.key, to: realKey });
    for (const dataClass of touched) this.ctx.emit('change', { dataClass });
    this.ctx.emit('outbox', { pending: (await scope.operations()).length });
  }

  private project(dataClass: string, values: Values): Values {
    const wanted = this.ctx.profile[dataClass]?.attributes;
    if (!wanted) return values;
    const names = new Set(wanted.map((a) => a.split('.')[0]!));
    return Object.fromEntries(Object.entries(values).filter(([n]) => names.has(n)));
  }

  private async fetch(op: EntityOp): Promise<Entity<Values> | null> {
    try { return await this.ctx.client.dataclass(op.dataClass).get(op.key); } catch (error) {
      if (error instanceof FourDError && error.kind === 'notFound') return null;
      throw error;
    }
  }

  private info(dataClass: string): Promise<DataClassInfo | undefined> { return this.ctx.client.internals.hydrationInfo(dataClass); }
  private async numericTest(dataClass: string | undefined): Promise<(name: string) => boolean> {
    const info = dataClass ? await this.info(dataClass) : undefined;
    return (name) => ['long', 'long64', 'number', 'short', 'word'].includes(info?.attributes.get(name)?.type ?? '');
  }
}

/** Runs an action as an ordinary class function with positional arguments. */
export function callAction(client: FourDClient, action: ActionDefinition, params: Values, key?: string): Promise<unknown> {
  const args = action.parameters.map((p) => params[p.name] ?? p.default ?? null);
  if (!action.dataClass) return client.call(action.name, args);
  const { rest } = client;
  if (key === undefined) return client.dataclass(action.dataClass).call(action.name, args);
  return rest.json(rest.uri.dataClass(action.dataClass, { key, call: action.name }), { method: 'POST', body: args });
}
