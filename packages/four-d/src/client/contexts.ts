import type { AuthStrategy } from '../auth';
import { Emitter } from '../events';
import type { Unsubscribe } from '../ports';
import type { FourDConfig } from './config';
import { createFourD, type FourDClient } from './index';

export interface FourDContextConfig extends Omit<FourDConfig, 'baseUrl' | 'contextId' | 'auth'> {
  id: string;
  server: string;
  auth: AuthStrategy;
}

/** Keeps several servers, tenants or identities apart. Each context has its own session and namespace. */
export class FourDContexts {
  private readonly clients = new Map<string, FourDClient>();
  private readonly events = new Emitter<{ change: FourDClient | undefined }>();
  private activeId?: string;

  /** Defaults shared by all contexts, e.g. transport, secrets and security. */
  constructor(private readonly defaults: Partial<Omit<FourDConfig, 'baseUrl' | 'contextId' | 'cookieStore'>> = {}) {}

  add(config: FourDContextConfig): FourDClient {
    const { id, server, ...rest } = config;
    if (this.clients.has(id)) throw new TypeError(`Context "${id}" already exists`);
    const client = createFourD({ ...this.defaults, ...rest, baseUrl: server, contextId: id });
    this.clients.set(id, client);
    return client;
  }

  get(id: string): FourDClient | undefined { return this.clients.get(id); }
  get ids(): string[] { return [...this.clients.keys()]; }
  get active(): FourDClient | undefined { return this.activeId === undefined ? undefined : this.clients.get(this.activeId); }

  /** Switches the active context. The previous one releases its server resources but stays logged in. */
  async activate(id: string): Promise<FourDClient> {
    const next = this.clients.get(id);
    if (!next) throw new TypeError(`Unknown context "${id}"`);
    if (this.activeId === id) return next;
    const previous = this.active;
    this.activeId = id;
    await previous?.disconnect();
    this.events.emit('change', next);
    return next;
  }

  /** Logs out and forgets a context. Unsent offline writes make this fail unless discarded. */
  async remove(id: string, options: { discardPending?: boolean } = {}): Promise<void> {
    const client = this.clients.get(id);
    if (!client) return;
    await client.auth.logout(options);
    await client.dispose();
    this.clients.delete(id);
    if (this.activeId === id) { this.activeId = undefined; this.events.emit('change', undefined); }
  }

  onChange(listener: (client: FourDClient | undefined) => void): Unsubscribe { return this.events.on('change', listener); }
}
