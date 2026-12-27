export type FourDErrorKind =
  | 'network' | 'auth' | 'pendingVerify' | 'sessionLimit' | 'notFound' | 'conflict' | 'offline'
  | 'catalogChanged' | 'rejected' | 'server' | 'protocol' | 'cancelled';

/** One entry of a 4D `__ERROR` collection. */
export interface ServerError {
  errCode?: number;
  message?: string;
  componentSignature?: string;
  [extra: string]: unknown;
}

export interface FourDErrorInit {
  httpStatus?: number;
  serverErrors?: ServerError[];
  response?: unknown;
  retryable?: boolean;
  /** Finer classification inside a kind, e.g. `locked`, `forbidden`, `entitySet`. */
  reason?: string;
  /** True when the request may have reached the server although no reliable answer came back. */
  ambiguous?: boolean;
  cause?: unknown;
}

export class FourDError extends Error {
  readonly httpStatus?: number;
  readonly serverErrors?: ServerError[];
  readonly response?: unknown;
  readonly retryable: boolean;
  readonly reason?: string;
  readonly ambiguous: boolean;

  constructor(readonly kind: FourDErrorKind, message: string, init: FourDErrorInit = {}) {
    super(message, init.cause === undefined ? undefined : { cause: init.cause });
    this.name = new.target.name;
    this.httpStatus = init.httpStatus;
    this.serverErrors = init.serverErrors;
    this.response = init.response;
    this.retryable = init.retryable ?? false;
    this.reason = init.reason;
    this.ambiguous = init.ambiguous ?? false;
  }

  /** First 4D error code, if any. */
  get code(): number | undefined {
    return this.serverErrors?.find((e) => e.errCode !== undefined)?.errCode;
  }

  hasCode(...codes: number[]): boolean {
    return this.serverErrors?.some((e) => e.errCode !== undefined && codes.includes(e.errCode)) ?? false;
  }

  /** Safe for logs: leaves out the response body, which may hold record data. */
  toJSON(): Record<string, unknown> {
    return {
      name: this.name, kind: this.kind, reason: this.reason, message: this.message,
      httpStatus: this.httpStatus, codes: this.serverErrors?.map((e) => e.errCode), retryable: this.retryable,
    };
  }
}

type Ctor = new (message: string, init?: FourDErrorInit) => FourDError;
const define = (kind: FourDErrorKind) =>
  class extends FourDError {
    constructor(message: string, init?: FourDErrorInit) { super(kind, message, init); }
  };

export class FourDNetworkError extends define('network') {}
export class FourDAuthError extends define('auth') {}
export class FourDPendingVerifyError extends define('pendingVerify') {}
export class FourDSessionLimitError extends define('sessionLimit') {}
export class FourDNotFoundError extends define('notFound') {}
export class FourDConflictError extends define('conflict') {}
export class FourDOfflineError extends define('offline') {}
export class FourDCatalogChangedError extends define('catalogChanged') {}
export class FourDRejectedError extends define('rejected') {}
export class FourDServerError extends define('server') {}
export class FourDProtocolError extends define('protocol') {}
export class FourDCancelledError extends define('cancelled') {}

/** Error codes observed on 4D Server 21.2; see docs/protocol/compatibility.md. */
export const ErrorCode = {
  staleStamp: 1263,
  attributeNotFound: 1500,
  entityNotFound: 1542,
  notLoggedIn: 1651,
  functionForbidden: 1656,
  dataClassNotFound: 1800,
  entitySetNotFound: 1802,
  sessionLimit: 1823,
  methodNotAllowed: 1829,
} as const;

interface StatusEnvelope { success?: boolean; status?: number; statusText?: string }

const asRecord = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;

/** Extracts `__ERROR` / `__ERRORS` entries. */
export function serverErrorsOf(body: unknown): ServerError[] {
  const record = asRecord(body);
  const raw = record?.['__ERROR'] ?? record?.['__ERRORS'];
  return Array.isArray(raw) ? (raw as ServerError[]) : [];
}

/** Maps a 4D response to a typed error, or returns undefined when it reports success. */
export function errorFromResponse(httpStatus: number, body: unknown): FourDError | undefined {
  const errors = serverErrorsOf(body);
  const status = asRecord(asRecord(body)?.['__STATUS']) as StatusEnvelope | undefined;
  const failed = httpStatus >= 400 || errors.length > 0 || status?.success === false;
  if (!failed) return undefined;

  const has = (...codes: number[]) => errors.some((e) => e.errCode !== undefined && codes.includes(e.errCode));
  const message = errors.find((e) => e.message)?.message ?? status?.statusText ?? `4D request failed (HTTP ${httpStatus})`;
  const make = (Type: Ctor, extra: FourDErrorInit = {}) =>
    new Type(message, { httpStatus, serverErrors: errors, response: body, ...extra });

  if (httpStatus === 402 || has(ErrorCode.sessionLimit)) return make(FourDSessionLimitError, { retryable: true });
  if (has(ErrorCode.notLoggedIn)) return make(FourDAuthError, { reason: 'notLoggedIn', retryable: true });
  // 4D answers 401 both for "not logged in" (1651) and for missing privileges (155x).
  if (httpStatus === 401) return make(FourDAuthError, { reason: errors.length ? 'forbidden' : 'unauthorized' });
  // Functions report a missing execute privilege with HTTP 500.
  if (has(ErrorCode.functionForbidden)) return make(FourDAuthError, { reason: 'forbidden' });
  if (status?.status === 2 || has(ErrorCode.staleStamp)) return make(FourDConflictError, { reason: 'staleStamp' });
  if (status?.status === 3) return make(FourDConflictError, { reason: 'locked', retryable: true });
  if (has(ErrorCode.entitySetNotFound)) return make(FourDNotFoundError, { reason: 'entitySet' });
  if (status?.status === 5 || has(ErrorCode.entityNotFound)) return make(FourDNotFoundError, { reason: 'entity' });
  if (httpStatus === 404) return make(FourDNotFoundError);
  if ([502, 503, 504].includes(httpStatus) && errors.length === 0) {
    return make(FourDNetworkError, { reason: 'gateway', retryable: true, ambiguous: true });
  }
  if (httpStatus >= 500) return make(FourDServerError);
  return make(FourDRejectedError);
}
