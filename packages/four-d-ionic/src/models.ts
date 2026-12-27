import {
  FourDError, parseConnectLink, type AttributeInfo, type ConnectLink, type ConnectLinkOptions, type Entity, type FourDClient, type FourDContextConfig, type FourDContexts, type MediaResource,
} from '@miyako/four-d';
import type { OfflineClient, OutboxOperation, Resolution, SyncProgress, Values } from './deps';
import { messageOf, Model } from './model';

/** Login form. The password is handed over and never kept in the state. */
export class LoginModel extends Model<{ busy: boolean; error?: string; reason?: string; step: 'login' | 'verify' | 'done' }> {
  constructor(private readonly client: FourDClient) { super({ busy: false, step: 'login' }); }

  submit(credentials: unknown): Promise<boolean> {
    return this.attempt(async () => ((await this.client.auth.login(credentials)).pendingVerify ? 'verify' : 'done'));
  }
  verify(code: string): Promise<boolean> {
    return this.attempt(async () => { await this.client.auth.verify(code.trim()); return 'done'; });
  }
  restart(): void { this.update({ step: 'login', error: undefined, reason: undefined }); }

  private async attempt(work: () => Promise<'verify' | 'done'>): Promise<boolean> {
    if (this.state.busy) return false;
    this.update({ busy: true, error: undefined, reason: undefined });
    try {
      const step = await work();
      this.update({ busy: false, step });
      return true;
    } catch (error) {
      this.update({ busy: false, error: messageOf(error), reason: error instanceof FourDError ? error.reason ?? error.kind : undefined });
      return false;
    }
  }
}

/** Server list with onboarding by link or QR code. A scanned server is only used after `accept()`. */
export class ServerPickerModel extends Model<{ servers: { id: string; active: boolean }[]; proposal?: ConnectLink; error?: string }> {
  constructor(private readonly contexts: FourDContexts, private readonly link: ConnectLinkOptions) { super({ servers: [] }); this.refresh(); }

  propose(text: string): boolean {
    try { this.update({ proposal: parseConnectLink(text, this.link), error: undefined }); return true; } catch (error) {
      this.update({ proposal: undefined, error: messageOf(error) });
      return false;
    }
  }
  reject(): void { this.update({ proposal: undefined }); }

  /** Creates the context for the proposed server. Show `proposal.host` to the user before calling this. */
  accept(id: string, config: Omit<FourDContextConfig, 'id' | 'server'>): FourDClient {
    const { proposal } = this.state;
    if (!proposal) throw new TypeError('No server was proposed');
    const client = this.contexts.add({ ...config, id, server: proposal.server, app: proposal.appId ? { ...config.app, id: proposal.appId } : config.app });
    this.update({ proposal: undefined });
    this.refresh();
    return client;
  }
  async activate(id: string): Promise<void> { await this.contexts.activate(id); this.refresh(); }
  async remove(id: string, options?: { discardPending?: boolean }): Promise<void> { await this.contexts.remove(id, options); this.refresh(); }
  private refresh(): void { this.update({ servers: this.contexts.ids.map((id) => ({ id, active: this.contexts.get(id) === this.contexts.active })) }); }
}

/** Connection and synchronization indicator, pending task list and conflict list. */
export class SyncModel extends Model<{ status: string; progress?: SyncProgress; operations: OutboxOperation[]; lastSync?: Date; error?: string }> {
  private readonly off: (() => void)[];
  constructor(private readonly client: FourDClient, private readonly offline: OfflineClient) {
    super({ status: client.state.status, operations: [] });
    this.off = [
      client.on('state', ({ state }) => { this.update({ status: state.status, progress: state.status === 'syncing' ? state.progress : undefined }); }),
      offline.on('outbox', () => { void this.refresh(); }),
      offline.on('sync', ({ error }) => { this.update({ error: error === undefined ? undefined : messageOf(error) }); void this.refresh(); }),
    ];
    void this.refresh();
  }
  get pending(): number { return this.state.operations.length; }
  get conflicts(): OutboxOperation[] { return this.state.operations.filter((o) => o.state === 'conflict'); }
  /** Operations that need a decision by the user. */
  get blocked(): OutboxOperation[] { return this.state.operations.filter((o) => ['conflict', 'failed', 'unknown'].includes(o.state)); }

  async sync(): Promise<void> { try { await this.offline.sync(); } catch (error) { if (!(error instanceof FourDError)) throw error; } }
  async resolve(id: string, resolution: Resolution): Promise<void> { await this.offline.resolve(id, resolution); await this.refresh(); }
  async refresh(): Promise<void> {
    if (!this.client.auth.isAuthenticated) { this.update({ operations: [], lastSync: undefined }); return; }
    this.update({ operations: await this.offline.pending(), lastSync: await this.offline.lastSync() });
  }
  override dispose(): void { for (const off of this.off) off(); super.dispose(); }
}

/** Attribute-by-attribute view of one conflict. */
export function conflictRows(operation: OutboxOperation): { attribute: string; base: unknown; local: unknown; server: unknown; conflicting: boolean }[] {
  const { conflict } = operation;
  if (!conflict) return [];
  return Object.keys({ ...conflict.local, ...Object.fromEntries(conflict.attributes.map((a) => [a, 0])) }).map((attribute) => ({
    attribute, base: conflict.base[attribute] ?? null, local: conflict.local[attribute] ?? null,
    server: conflict.server ? conflict.server[attribute] ?? null : undefined, conflicting: conflict.attributes.includes(attribute),
  }));
}

export type FieldInput = 'text' | 'number' | 'checkbox' | 'date' | 'time' | 'relation' | 'picture' | 'file' | 'json';
export interface FormField { name: string; label: string; input: FieldInput; readOnly: boolean; required: boolean; attribute: AttributeInfo }

const INPUTS: Record<string, FieldInput> = {
  bool: 'checkbox', date: 'date', duration: 'time', image: 'picture', blob: 'file', object: 'json',
  long: 'number', long64: 'number', number: 'number', short: 'number', word: 'number', byte: 'number', float: 'number',
};
const labelOf = (name: string): string => { const words = name.replace(/([\p{Ll}\d])(\p{Lu})/gu, '$1 $2').replace(/_/g, ' '); return words.charAt(0).toUpperCase() + words.slice(1); };

/** Form fields for a dataclass, derived from the catalog. To-many relations are left out. */
export async function formFields(client: FourDClient, dataClass: string, options: { attributes?: string[]; labels?: Record<string, string> } = {}): Promise<FormField[]> {
  const info = (await client.catalog()).dataClass(dataClass);
  const names = options.attributes ?? [...info.attributes.keys()].filter((n) => !n.startsWith('__'));
  return names.flatMap((name) => {
    const attribute = info.attributes.get(name);
    if (!attribute) throw new TypeError(`${dataClass} has no attribute "${name}"`);
    if (attribute.kind === 'relatedEntities') return [];
    return [{
      name, attribute, label: options.labels?.[name] ?? labelOf(name), input: attribute.kind === 'relatedEntity' ? 'relation' as const : INPUTS[attribute.type] ?? 'text',
      readOnly: attribute.readOnly || attribute.autoSequence, required: attribute.notNull && !attribute.autoSequence,
    }];
  });
}

/** Edits one entity. After a conflict, `reload()` shows the server version and keeps the user's input in `lost`. */
export class EntityFormModel<T = Values> extends Model<{ busy: boolean; error?: string; conflict: boolean; dirty: string[]; missing: string[]; lost?: Partial<T> }> {
  constructor(readonly entity: Entity<T>, readonly fields: FormField[]) { super({ busy: false, conflict: false, dirty: entity.dirty, missing: [] }); }

  set<K extends keyof T & string>(name: K, value: T[K]): void { this.entity.set(name, value); this.update({ dirty: this.entity.dirty, error: undefined }); }

  async save(): Promise<boolean> {
    const missing = this.fields.filter((f) => f.required && !f.readOnly && [undefined, null, ''].includes(this.entity.get(f.name as keyof T & string) as never)).map((f) => f.name);
    this.update({ missing });
    if (missing.length || this.state.busy) return false;
    this.update({ busy: true, error: undefined, conflict: false });
    try { await this.entity.save(); this.update({ busy: false, dirty: [] }); return true; } catch (error) {
      this.update({ busy: false, error: messageOf(error), conflict: error instanceof FourDError && error.reason === 'staleStamp' });
      return false;
    }
  }
  async reload(): Promise<void> {
    const lost = Object.fromEntries(this.entity.dirty.map((n) => [n, this.entity.get(n as keyof T & string)])) as Partial<T>;
    await this.entity.reload();
    this.update({ conflict: false, error: undefined, dirty: [], lost });
  }
}

/** Searches the target class of a relation. The text is always sent as a parameter, with literal wildcards added. */
export class RelationPickerModel<R = Values> extends Model<{ busy: boolean; options: Entity<R>[]; count: number; error?: string }> {
  private request?: AbortController;
  constructor(private readonly client: FourDClient, private readonly config: { dataClass: string; searchAttribute: string; top?: number }) { super({ busy: false, options: [], count: 0 }); }

  async search(text: string): Promise<void> {
    this.request?.abort();
    const request = (this.request = new AbortController());
    this.update({ busy: true, error: undefined });
    const { dataClass, searchAttribute, top = 20 } = this.config;
    // "@" is 4D's wildcard, so what the user typed must not contain it.
    const term = text.replace(/@/g, '').trim();
    const query = this.client.dataclass<R>(dataClass).query({ orderBy: searchAttribute, top });
    try {
      const page = await (term ? query.where(`${searchAttribute} = :1`, [`@${term}@`]) : query).fetch({ signal: request.signal });
      if (!request.signal.aborted) this.update({ busy: false, options: [...page.entities], count: page.count });
    } catch (error) { if (!request.signal.aborted) this.update({ busy: false, error: messageOf(error) }); }
  }
  override dispose(): void { this.request?.abort(); super.dispose(); }
}

/** Shows a picture through the authenticated transport as an object URL, which `dispose()` frees. */
export class PictureModel extends Model<{ busy: boolean; url?: string; error?: string }> {
  constructor() { super({ busy: false }); }
  async show(media: MediaResource | null | undefined, format?: string): Promise<void> {
    this.release();
    if (!media) return;
    this.update({ busy: true, error: undefined });
    try {
      const content = await media.load({ format });
      this.update({ busy: false, url: content ? URL.createObjectURL(new Blob([content.bytes as BlobPart], { type: content.contentType })) : undefined });
    } catch (error) { this.update({ busy: false, error: messageOf(error) }); }
  }
  private release(): void { if (this.state.url) { URL.revokeObjectURL(this.state.url); this.update({ url: undefined }); } }
  override dispose(): void { this.release(); super.dispose(); }
}
