import type { SessionOptions } from '../client/config';
import type { RestClient } from '../client/rest';
import { FourDAuthError, FourDError, FourDNetworkError } from '../errors';
import type { SecretStore, Unsubscribe } from '../ports';
import type { StateMachine } from '../session/state';
import type { AuthResult, AuthStrategy } from './index';

export interface AuthHooks {
  onLogin(result: AuthResult): Promise<void>;
  onLogout(): Promise<void>;
  onExpired(): void;
}

/** Runs before the current identity is dropped; throw to veto, e.g. because of unsent writes. */
export type LogoutGuard = (options: LogoutOptions) => Promise<void>;
export interface LogoutOptions { discardPending?: boolean }

export const defaultIdentity = (info: Record<string, unknown> | undefined): string | undefined => {
  for (const name of ['userId', 'userID', 'ID', 'id', 'login', 'email', 'name']) {
    const value = info?.[name];
    if (typeof value === 'string' || typeof value === 'number') return String(value);
  }
  return undefined;
};

export class AuthManager {
  private credentials: { value: unknown } | undefined;
  private guards = new Set<LogoutGuard>();
  private cleanups = new Set<LogoutGuard>();
  private result: AuthResult | undefined;

  constructor(
    private readonly rest: RestClient,
    private readonly strategy: AuthStrategy | undefined,
    private readonly state: StateMachine,
    private readonly session: SessionOptions,
    private readonly namespace: string,
    private readonly hooks: AuthHooks,
  ) {
    rest.onSessionExpired = () => this.renew();
  }

  get userInfo(): Record<string, unknown> | undefined { return this.result?.userInfo; }
  get privileges(): unknown { return this.result?.privileges; }
  get isAuthenticated(): boolean { return this.result !== undefined; }

  /** Stable user identifier used to separate local data; undefined while nobody is logged in. */
  get identity(): string | undefined {
    return this.result ? (this.session.identity ?? defaultIdentity)(this.result.userInfo) : undefined;
  }

  /** Registers a check that runs before logout and before a user switch. */
  guardLogout(guard: LogoutGuard): Unsubscribe { this.guards.add(guard); return () => { this.guards.delete(guard); }; }

  /** Registers work to do once logout is certain but the session still exists, e.g. to unregister a device. */
  beforeSessionEnds(cleanup: LogoutGuard): Unsubscribe { this.cleanups.add(cleanup); return () => { this.cleanups.delete(cleanup); }; }

  /** Checks the session, e.g. after the app was resumed, and renews it when possible. */
  async revalidate(): Promise<boolean> {
    if (!this.result) return false;
    try { await this.rest.json(this.rest.uri.info()); return true; } catch (error) {
      if (error instanceof FourDAuthError) return false;
      throw error;
    }
  }

  /**
   * Logs in. Resolves with `pendingVerify: true` when a code must be confirmed through `verify()`.
   * Logging in while another user is active ends that user's session first, with the same checks as `logout()`.
   */
  async login(credentials?: unknown, options: LogoutOptions = {}): Promise<AuthResult> {
    // 4D adds privileges to a session, so the next user must never inherit the previous one.
    if (this.result) await this.end(options);
    this.rest.invalidateSession();
    const result = await this.attempt((s) => s.login(this.rest, credentials));
    if (!result.pendingVerify) this.remember(credentials);
    return result;
  }

  async verify(code: string): Promise<AuthResult> {
    return this.attempt((s) => {
      if (!s.verify) throw new FourDAuthError(`The ${s.name ?? 'configured'} strategy has no verification step`);
      return s.verify(this.rest, code);
    }, 'pendingVerify');
  }

  /** Ends the session. Local cleanup happens even when the server cannot be reached. */
  async logout(options: LogoutOptions = {}): Promise<void> {
    await this.end(options);
    this.state.set({ status: 'guest' });
  }

  private async end(options: LogoutOptions): Promise<void> {
    await this.runGuards(options);
    await this.hooks.onLogout();
    let ended = false;
    try {
      await this.strategy?.logout?.(this.rest);
      ended = this.strategy?.endsServerSession === true;
    } catch (error) {
      if (!(error instanceof FourDError)) throw error;
    }
    await this.forget();
    // A cookie may only be kept once the server has confirmed that it carries no rights any more.
    if (this.session.keepCookieOnLogout && ended) this.rest.invalidateSession();
    else await this.rest.clearCookies();
  }

  /** Reuses a stored session. Returns false when the server no longer knows it. */
  async resume(): Promise<boolean> {
    if (!this.strategy?.resume || !(await this.mayHaveSession())) return false;
    const result = await this.strategy.resume(this.rest);
    if (!result) return false;
    const stored = await this.storedIdentity();
    await this.accept({ ...result, userInfo: result.userInfo ?? stored });
    return true;
  }

  /** userInfo of the last login on this device, for offline start. */
  async storedIdentity(): Promise<Record<string, unknown> | undefined> {
    const raw = await this.secrets?.get(this.key);
    if (!raw) return undefined;
    try { return (JSON.parse(raw) as { userInfo?: Record<string, unknown> }).userInfo; } catch { return undefined; }
  }

  /** Adopts the stored user without a server round trip. Data stays protected: the cookie is unchanged. */
  adoptOffline(userInfo: Record<string, unknown> | undefined): void { this.result = { userInfo }; }

  /** Logs in from `session.credentials` when the application provides them. */
  async loginSilently(): Promise<boolean> {
    const provided = await this.session.credentials?.();
    if (provided === undefined) return false;
    const result = await this.attempt((s) => s.login(this.rest, provided));
    return !result.pendingVerify;
  }

  private get secrets(): SecretStore | undefined { return this.session.persist ? this.session.secrets : undefined; }
  private get key(): string { return `fourd.identity.${this.namespace}`; }

  /** The browser hides its cookies, so there the only way to know is to ask the server. */
  private async mayHaveSession(): Promise<boolean> { return this.platformCookies || this.rest.hasCookies(); }
  platformCookies = false;

  private async runGuards(options: LogoutOptions): Promise<void> {
    for (const guard of [...this.guards]) await guard(options);
    for (const cleanup of [...this.cleanups]) await cleanup(options);
  }

  private remember(credentials: unknown): void {
    const keep = this.session.reauthenticate !== false && !this.session.credentials && (this.strategy?.reusable?.(credentials) ?? true);
    this.credentials = keep ? { value: credentials } : undefined;
  }

  private async forget(): Promise<void> {
    this.credentials = undefined;
    this.result = undefined;
    await this.secrets?.remove(this.key);
  }

  private async attempt(run: (strategy: AuthStrategy) => Promise<AuthResult>, onFailure: 'denied' | 'pendingVerify' = 'denied'): Promise<AuthResult> {
    if (!this.strategy) throw new FourDAuthError('No auth strategy is configured', { reason: 'configuration' });
    const before = this.state.current;
    this.state.set({ status: 'authenticating' });
    try {
      const result = await run(this.strategy);
      if (result.pendingVerify) this.state.set({ status: 'pendingVerify', statusText: result.statusText });
      else await this.accept(result);
      return result;
    } catch (error) {
      if (error instanceof FourDAuthError) {
        this.state.set({ status: onFailure, statusText: error.message });
      } else this.state.set(['pendingVerify', 'expired', 'denied', 'offlineReady'].includes(before.status) ? before : { status: 'guest' });
      throw error;
    }
  }

  private async accept(result: AuthResult): Promise<void> {
    this.result = result;
    await this.secrets?.set(this.key, JSON.stringify({ userInfo: result.userInfo }));
    await this.hooks.onLogin(result);
    this.state.set({ status: 'ready', userInfo: result.userInfo, privileges: result.privileges });
  }

  /** Single-flight is ensured by RestClient. */
  private async renew(): Promise<void> {
    const identity = this.identity;
    const hadSession = this.result !== undefined;
    if (hadSession) {
      this.hooks.onExpired();
      this.state.set({ status: 'expired' });
    }
    const credentials = this.session.reauthenticate === false ? undefined
      : this.credentials?.value ?? (await this.session.credentials?.());
    if (credentials === undefined || !hadSession) {
      throw new FourDAuthError(hadSession ? 'The session has expired' : 'Not logged in', { reason: hadSession ? 'expired' : 'notLoggedIn' });
    }
    try {
      const result = await this.attempt((s) => s.login(this.rest, credentials));
      if (result.pendingVerify) throw new FourDAuthError('Verification is required', { reason: 'pendingVerify' });
    } catch (error) {
      // Refused credentials are not tried again; a network failure or a full server may pass.
      if (error instanceof FourDAuthError) this.credentials = undefined;
      else if (!(error instanceof FourDNetworkError)) this.state.set({ status: 'expired' });
      throw error;
    }
    if (this.identity !== identity) {
      throw new FourDAuthError('Another user is logged in now; the request was not repeated', { reason: 'identityChanged' });
    }
  }
}
