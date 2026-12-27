import type { RestClient } from '../client/rest';
import { FourDAuthError, FourDProtocolError } from '../errors';
import { isObject } from '../protocol';

export interface AuthResult {
  userInfo?: Record<string, unknown>;
  privileges?: unknown;
  pendingVerify?: boolean;
  statusText?: string;
}

export interface AuthStrategy {
  readonly name?: string;
  login(rest: RestClient, credentials: unknown): Promise<AuthResult>;
  logout?(rest: RestClient): Promise<void>;
  /** True when `logout` makes the server drop the session's privileges. */
  readonly endsServerSession?: boolean;
  /** Second step after a `pendingVerify` result. */
  verify?(rest: RestClient, code: string): Promise<AuthResult>;
  /** Tells whether the current cookie is still logged in; undefined when it is not. */
  resume?(rest: RestClient): Promise<AuthResult | undefined>;
  /** False for one-time credentials, which must not be kept for a silent re-login. */
  reusable?(credentials: unknown): boolean;
  headers?(): Record<string, string>;
}

/** Extracts a function result: 4D wraps scalars and objects in `{result}`. */
export const unwrapResult = (body: unknown): unknown => (isObject(body) && 'result' in body ? body['result'] : body);

/** Accepts only an object whose `success` is literally true; anything else is a refusal. */
export function readAuthAnswer(body: unknown): AuthResult {
  const answer = unwrapResult(body);
  if (!isObject(answer)) {
    throw new FourDAuthError('The login function did not return a {success} object', { reason: 'contract' });
  }
  const statusText = typeof answer['statusText'] === 'string' && answer['statusText'] ? answer['statusText'] : undefined;
  if (answer['verify'] === true) return { pendingVerify: true, statusText };
  if (answer['success'] !== true) throw new FourDAuthError(statusText ?? 'Login refused', { reason: 'denied' });
  return { userInfo: isObject(answer['userInfo']) ? answer['userInfo'] : undefined, privileges: answer['privileges'], statusText };
}

/** `$info` lists the session's privileges once a user is logged in, and answers 401 to guests. */
export async function resumeFromInfo(rest: RestClient): Promise<AuthResult | undefined> {
  try {
    const info = await rest.json<Record<string, unknown>>(rest.uri.info(), { authenticated: false });
    const privileges = isObject(info) ? info['privileges'] : undefined;
    const granted = Array.isArray(privileges) ? privileges.length > 0 : isObject(privileges) && Object.keys(privileges).length > 0;
    return granted ? { privileges } : undefined;
  } catch (error) {
    if (error instanceof FourDAuthError) return undefined;
    throw error;
  }
}

export interface ForceLoginOptions {
  /** Datastore function called with the credentials as its single argument. Default `authentify`. */
  functionName?: string;
  /** Datastore function that ends the server session's privileges, e.g. `logout`. */
  logoutFunction?: string;
  /** Maps credentials to the argument list, for functions taking `(name; password)`. */
  toArguments?: (credentials: unknown) => unknown[];
}

/** 4D 20 R6+ force-login mode: an exposed datastore function calls `Session.setPrivileges()`. */
export function forceLogin(options: ForceLoginOptions = {}): AuthStrategy {
  const fn = options.functionName ?? 'authentify';
  const toArguments = options.toArguments ?? ((credentials) => [credentials]);
  return {
    name: 'forceLogin',
    endsServerSession: options.logoutFunction !== undefined,
    async login(rest, credentials) {
      return readAuthAnswer(await rest.json(rest.uri.catalog(fn), { method: 'POST', body: toArguments(credentials), authenticated: false }));
    },
    async logout(rest) {
      if (!options.logoutFunction) return;
      const answer = unwrapResult(await rest.json(rest.uri.catalog(options.logoutFunction), { method: 'POST', body: [], authenticated: false }));
      if (isObject(answer) && answer['success'] === false) throw new FourDAuthError('The server did not end the session', { reason: 'logout' });
    },
    resume: resumeFromInfo,
  };
}

export interface DirectoryCredentials { name: string; password: string }

/**
 * Legacy `$directory/login` for servers that do not use force login. Never selected automatically.
 * 4D 21.2 answers `true` to wrong credentials when force login is on, so the session is checked afterwards.
 */
export function legacyDirectoryLogin(options: { sessionMinutes?: number } = {}): AuthStrategy {
  return {
    name: 'legacyDirectoryLogin',
    async login(rest, credentials) {
      const { name, password } = credentials as DirectoryCredentials;
      if (!rest.uri.origin.startsWith('https:') && !/\/\/(localhost|127\.|\[::1\])/.test(rest.uri.origin)) {
        throw new FourDProtocolError('Directory login requires HTTPS', { reason: 'configuration' });
      }
      const accepted = unwrapResult(await rest.json(rest.uri.directoryLogin(), {
        method: 'POST', authenticated: false,
        headers: { 'username-4D': name, 'password-4D': password, 'session-4D-length': String(options.sessionMinutes ?? 60) },
      }));
      if (accepted !== true) throw new FourDAuthError('Login refused', { reason: 'denied' });
      try {
        await rest.json(rest.uri.info(), { authenticated: false });
      } catch (error) {
        if (error instanceof FourDAuthError) {
          throw new FourDAuthError('The server accepted $directory/login but granted no access; it probably uses force login', { reason: 'denied', cause: error });
        }
        throw error;
      }
      return { userInfo: { name } };
    },
    resume: resumeFromInfo,
  };
}

export interface MobileCredentials { email: string }

/**
 * Email + code login through the 4D companion (docs/protocol/companion-contract.md). This is the
 * companion's own contract, not the private protocol of the official Go Mobile apps.
 */
export function mobileAuth(options: ForceLoginOptions = {}): AuthStrategy {
  const base = forceLogin(options);
  let pendingEmail: string | undefined;
  return {
    ...base,
    name: 'mobile',
    async login(rest, credentials) {
      const { email } = credentials as MobileCredentials;
      const result = await base.login(rest, { kind: 'mobile', email });
      pendingEmail = result.pendingVerify ? email : undefined;
      return result;
    },
    async verify(rest, code) {
      if (!pendingEmail) throw new FourDAuthError('No verification is pending', { reason: 'denied' });
      const result = await base.login(rest, { kind: 'verify', email: pendingEmail, code });
      pendingEmail = undefined;
      return result;
    },
    reusable: () => false,
  };
}

/** Companion guest login: a session with the guest role only. */
export function guestAuth(options: ForceLoginOptions = {}): AuthStrategy {
  const base = forceLogin(options);
  return { ...base, name: 'guest', login: (rest) => base.login(rest, { kind: 'guest' }), reusable: () => true };
}

/** Wraps application-defined handshakes (OAuth, SSO, OTP…). Cookies stay with the session manager. */
export function customAuth(strategy: AuthStrategy): AuthStrategy {
  return { name: 'custom', resume: resumeFromInfo, ...strategy };
}
