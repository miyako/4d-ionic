import type { AuthStrategy } from '../auth';
import { FourDProtocolError } from '../errors';
import type { Logger, SecretStore } from '../ports';
import type { HttpTransport } from '../transport/types';
import type { CookieStore } from '../transport/cookies';

export interface SessionOptions {
  /** Keep the session cookie and userInfo across restarts. Requires `secrets`. */
  persist?: boolean;
  secrets?: SecretStore;
  /** Log in again, once, when the server reports an expired session. Default true. */
  reauthenticate?: boolean;
  /**
   * Supplies credentials for a silent re-login, e.g. from the Keychain. Without it, the credentials of
   * the last explicit login are kept in memory only, until logout.
   */
  credentials?: () => Promise<unknown | undefined>;
  /** Stable identity for storage isolation. Defaults to userInfo.userId / ID / login / email / name. */
  identity?: (userInfo: Record<string, unknown> | undefined) => string | undefined;
  /**
   * Keep the (now unprivileged) cookie after logout. 4D holds the licence seat until the session times
   * out, so keeping the cookie lets the next login on this device reuse the seat. Honoured only when the
   * strategy's logout function confirmed that the server dropped all privileges. Default false.
   */
  keepCookieOnLogout?: boolean;
}

export interface FourDConfig {
  baseUrl: string;
  restPath?: string;
  /** Defaults to `FetchTransport`. */
  transport?: HttpTransport;
  auth?: AuthStrategy;
  cookieStore?: CookieStore;
  session?: SessionOptions;
  timeout?: { connectMs?: number; requestMs?: number };
  security?: {
    /** Default true. */
    requireHttps?: boolean;
    /** Allows `http:` for loopback hosts and the Android emulator host. Default false. */
    allowInsecureLocalhost?: boolean;
  };
  app?: { id?: string; name?: string; version?: string };
  /** BCP 47 tag sent as Accept-Language; 4D localizes its error messages with it. */
  locale?: string;
  logger?: Logger;
  /** Metadata emitted by four-d-codegen, compared with the live catalog. */
  schema?: { hash: string; dataClasses?: Record<string, string> };
  /** Isolates persisted state of several contexts on the same server. */
  contextId?: string;
}

const LOOPBACK = /^(localhost|127(?:\.\d{1,3}){3}|\[::1\]|10\.0\.2\.2)$|\.localhost$/;

/** Validates a server URL; shared by the client and the onboarding parser. */
export function checkServerUrl(value: string, security: FourDConfig['security'] = {}): URL {
  let url: URL;
  try { url = new URL(value); } catch { throw invalid(`Invalid server URL: ${JSON.stringify(value)}`); }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw invalid(`Unsupported URL scheme "${url.protocol}"`);
  if (url.username || url.password) throw invalid('A server URL must not contain credentials');
  if (url.search || url.hash) throw invalid('A server URL must not contain a query or fragment');
  if (url.protocol === 'http:' && security.requireHttps !== false
    && !(security.allowInsecureLocalhost && LOOPBACK.test(url.hostname))) {
    throw invalid('HTTPS is required (see security.allowInsecureLocalhost for local development)');
  }
  return url;
}

const invalid = (message: string) => new FourDProtocolError(message, { reason: 'configuration' });

/** Throws when the configuration is unusable. `createFourD` runs it before anything is sent. */
export function validateConfig(config: FourDConfig): void {
  checkServerUrl(config.baseUrl, config.security);
  if (config.restPath !== undefined && !/^\/?[\w\-./]+$/.test(config.restPath)) throw invalid(`Invalid restPath "${config.restPath}"`);
  for (const [name, value] of Object.entries(config.timeout ?? {})) {
    if (value !== undefined && !(value > 0)) throw invalid(`timeout.${name} must be positive`);
  }
  if (config.session?.persist && !config.session.secrets && !config.cookieStore) {
    throw invalid('session.persist needs session.secrets (Keychain/Keystore) or a persistent cookieStore');
  }
}
