import {
  CompanionClient, FourDError, sha256, type FourDClient, type SecretStore, type Unsubscribe,
} from '@miyako/four-d';
import { type OfflineClient } from '@miyako/four-d-offline';

interface Handle { remove(): Promise<void> }

/** Subset of `@capacitor/app`. */
export interface AppPlugin { addListener(event: 'appStateChange', listener: (state: { isActive: boolean }) => void): Promise<Handle> }

/**
 * Checks the session when the app returns to the foreground, and synchronizes when an offline client is
 * given. Nothing has to happen on the way to the background: every local write is already durable.
 */
export function bindAppLifecycle(app: AppPlugin, client: FourDClient, offline?: OfflineClient): Unsubscribe {
  const handle = app.addListener('appStateChange', ({ isActive }) => {
    if (!isActive || !client.auth.isAuthenticated) return;
    if (offline) offline.background();
    else client.auth.revalidate().catch((error: unknown) => { if (!(error instanceof FourDError)) throw error; });
  });
  return () => { void handle.then((h) => h.remove()); };
}

type Permission = 'prompt' | 'prompt-with-rationale' | 'granted' | 'denied';
/** Subset of `@capacitor/push-notifications`. */
export interface PushPlugin {
  checkPermissions(): Promise<{ receive: Permission }>;
  requestPermissions(): Promise<{ receive: Permission }>;
  register(): Promise<void>;
  addListener(event: 'registration', listener: (token: { value: string }) => void): Promise<Handle>;
  addListener(event: 'registrationError', listener: (error: { error: string }) => void): Promise<Handle>;
  addListener(event: 'pushNotificationReceived', listener: (notification: unknown) => void): Promise<Handle>;
  addListener(event: 'pushNotificationActionPerformed', listener: (action: unknown) => void): Promise<Handle>;
}

export interface DeviceBackend {
  register(device: { deviceId: string; pushToken: string; platform: string; appId?: string }): Promise<void>;
  unregister(deviceId: string): Promise<void>;
}

/** Device registration through the 4D companion. */
export function companionDevices(client: FourDClient): DeviceBackend {
  const companion = new CompanionClient(client);
  return {
    async register(device) {
      const answer = await companion.registerDevice(device);
      if (!answer.success) throw new Error(answer.statusText || 'Device registration refused');
    },
    async unregister(deviceId) { await companion.unregisterDevice(deviceId); },
  };
}

export interface PushOptions {
  push: PushPlugin;
  client: FourDClient;
  secrets: SecretStore;
  platform: string;
  /** Default: the companion. */
  backend?: DeviceBackend;
  offline?: OfflineClient;
  onError?: (error: unknown) => void;
  /** Called after the sync was requested, e.g. to navigate. The payload is not proof of any data. */
  onNotification?: (notification: unknown) => void;
}

/**
 * Registers the device for the logged-in user and treats every push as a hint to synchronize. Lost, late
 * or repeated pushes are harmless because the data always comes from the server.
 */
export class PushRegistration {
  private readonly cleanup: Unsubscribe[] = [];
  private readonly backend: DeviceBackend;
  private token?: string;
  private registered?: string;
  /** Registration and withdrawal run one after another: the plugin may repeat its event at any time. */
  private tail: Promise<void> = Promise.resolve();

  constructor(private readonly options: PushOptions) { this.backend = options.backend ?? companionDevices(options.client); }

  /** Asks for permission when needed. Resolves with `denied` without disturbing the rest of the app. */
  async enable(): Promise<'granted' | 'denied'> {
    const { push, client } = this.options;
    let { receive } = await push.checkPermissions();
    if (receive === 'prompt' || receive === 'prompt-with-rationale') ({ receive } = await push.requestPermissions());
    if (receive !== 'granted') return 'denied';
    if (!this.cleanup.length) {
      const handles = await Promise.all([
        push.addListener('registration', ({ value }) => { this.token = value; void this.announce(); }),
        push.addListener('registrationError', ({ error }) => { this.options.onError?.(new Error(error)); }),
        push.addListener('pushNotificationReceived', (n) => { this.hint(n); }),
        push.addListener('pushNotificationActionPerformed', (n) => { this.hint(n); }),
      ]);
      this.cleanup.push(
        ...handles.map((h) => () => { void h.remove(); }),
        client.on('login', () => { void this.announce(); }),
        client.auth.beforeSessionEnds(() => this.withdraw()),
      );
    }
    await push.register();
    return 'granted';
  }

  /** Removes the registration of the current user from the server. */
  async disable(): Promise<void> {
    await this.withdraw();
    for (const off of this.cleanup.splice(0)) off();
  }

  private hint(notification: unknown): void {
    if (this.options.client.auth.isAuthenticated) this.options.offline?.background();
    this.options.onNotification?.(notification);
  }

  /** One installation has one ID per user, so a shared device never hands its registration over. */
  private async deviceId(): Promise<string> {
    const { client, secrets } = this.options;
    const key = `fourd.device.${client.namespace}.${sha256(client.auth.identity ?? 'anonymous').slice(0, 24)}`;
    const known = await secrets.get(key);
    if (known) return known;
    const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
    await secrets.set(key, id);
    return id;
  }

  private announce(): Promise<void> { return (this.tail = this.tail.then(() => this.register())); }
  private withdraw(): Promise<void> { return (this.tail = this.tail.then(() => this.unregister())); }

  private async register(): Promise<void> {
    const { client, platform } = this.options;
    if (!this.token || !client.auth.isAuthenticated) return;
    try {
      const deviceId = await this.deviceId();
      if (this.registered === `${deviceId}|${this.token}`) return;
      await this.backend.register({ deviceId, pushToken: this.token, platform, appId: client.config.app?.id });
      this.registered = `${deviceId}|${this.token}`;
    } catch (error) { this.options.onError?.(error); }
  }

  private async unregister(): Promise<void> {
    if (!this.registered) return;
    try { await this.backend.unregister(await this.deviceId()); } catch (error) { this.options.onError?.(error); }
    this.registered = undefined;
  }
}
