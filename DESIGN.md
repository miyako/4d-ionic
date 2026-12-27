# 4D Ionic + Capacitor SDK
## Developer Implementation Specification

**Status:** Proposed implementation baseline  
**Target:** TypeScript SDK for 4D REST / ORDA, with Ionic and Capacitor integrations  
**Primary repository:** `4d-ionic`  
**Audience:** SDK maintainers, application developers, 4D developers, QA and release engineering

---

# 1. Purpose and product definition

Build a portable, production-grade TypeScript SDK that allows application developers to create native and web clients for 4D Server through the 4D REST / ORDA interface.

The SDK must provide substantially more than a thin HTTP wrapper. It must model the 4D REST protocol, manage sessions and authentication, expose ORDA operations, provide optional offline data capabilities, and integrate with native device facilities through Capacitor.

The SDK is a behavioral implementation of the useful mobile-client capabilities associated with 4D Go Mobile. It is not a port of the official 4D Mobile App runtime or its native project generator. The official 4D Mobile App repository is a reference for behavior and mobile workflows; the REST API remains the protocol authority.

## 1.1 Product goals

- Provide an idiomatic TypeScript API over 4D REST / ORDA.
- Work independently of Angular, Ionic, React, Vue and Capacitor.
- Support browser, PWA, Node-based tests and Capacitor iOS/Android.
- Make session and cookie lifecycle explicit and reliable.
- Expose catalog metadata and all supported REST/ORDA operation families.
- Support typed application development through catalog-driven code generation.
- Offer optional offline-first data access and synchronization.
- Provide extension points for application-specific authentication and server-side mobile behavior.
- Maintain a verifiable compatibility record across supported 4D versions.
- Align protocol behavior and test cases with `miyako/4d-flutter`, without sharing language-specific implementation code.

## 1.2 Non-goals

- Reimplementing the 4D Mobile App project generator.
- Replacing ORDA or inventing a new server-side query language.
- Claiming that plain REST provides a complete change-feed or offline synchronization protocol.
- Transparently queueing arbitrary operations whose semantics are unsafe offline.
- Depending on Angular or Ionic inside the core package.
- Treating server-side entity sets as local offline storage.
- Guessing schema information that is not available in the REST catalog.

## 1.3 Normative language

The words **MUST**, **MUST NOT**, **SHOULD**, **SHOULD NOT** and **MAY** describe implementation requirements.

Every protocol capability must be assigned one of these evidence states:

- **Verified:** exercised successfully against a real 4D Server version and recorded in fixtures.
- **Implemented, unverified:** code exists, but real-server behavior has not been confirmed.
- **Provisional:** inferred from documentation or a prototype; requires validation.
- **Unsupported:** deliberately not implemented.
- **Server extension required:** requires the optional 4D companion component.

---

# 2. Architectural decisions

## 2.1 Core architectural principle

The core SDK is a framework-independent TypeScript library. Ionic and Capacitor are consumers of the core, not dependencies of it.

The dependency direction is:

```text
Ionic Angular / Ionic React / Ionic Vue / Vanilla TypeScript
                         |
                 Optional UI adapters
                         |
                Capacitor integration
                         |
       +-----------------+-----------------+
       |                                   |
   four_d core                       four_d_offline
       |                                   |
       +------------ Ports ----------------+
                         |
              HTTP / storage / network
                         |
                    4D REST
                         |
                    4D Server
```

The core must not import `@angular/*`, `@ionic/*`, `react`, `vue` or `@capacitor/*`.

## 2.2 Repository and package strategy

Use one monorepo with separately published packages.

| Package | Responsibility | Required dependency |
|---|---|---|
| `@miyako/four-d` | REST/ORDA client, catalog, query, entities, authentication, errors | None |
| `@miyako/four-d-capacitor` | Native HTTP, cookies, secure storage, SQLite, network, lifecycle, push and filesystem adapters | Core; Capacitor peers |
| `@miyako/four-d-offline` | Local store, mirror, outbox, synchronization and conflict resolution | Core and storage ports |
| `@miyako/four-d-codegen` | Catalog inspection and TypeScript generation | Core types |
| `@miyako/four-d-angular` | Angular providers, guards, signals, services and optional components | Core; Angular peer |
| `@miyako/four-d-react` | React hooks and providers | Core; React peer |
| `@miyako/four-d-vue` | Vue composables and providers | Core; Vue peer |
| `@miyako/four-d-ionic` | Convenience meta-package and optional headless UI integrations | Selected packages |

The first release should concentrate on `four-d` and `four-d-capacitor`. Package boundaries must nevertheless be designed from the beginning so offline, code generation and framework adapters can be added without breaking the core API.

## 2.3 Monorepo layout

```text
4d-ionic/
├── packages/
│   ├── four-d/
│   │   └── src/
│   │       ├── client/
│   │       ├── transport/
│   │       ├── protocol/
│   │       ├── uri/
│   │       ├── session/
│   │       ├── auth/
│   │       ├── datastore/
│   │       ├── catalog/
│   │       ├── dataclass/
│   │       ├── entity/
│   │       ├── selection/
│   │       ├── entity-set/
│   │       ├── functions/
│   │       ├── media/
│   │       ├── query/
│   │       ├── errors/
│   │       ├── events/
│   │       └── index.ts
│   ├── four-d-capacitor/
│   ├── four-d-offline/
│   ├── four-d-codegen/
│   ├── four-d-angular/
│   ├── four-d-react/
│   └── four-d-vue/
├── server/
│   └── companion/
├── examples/
│   ├── ionic-angular/
│   ├── ionic-react/
│   ├── ionic-vue/
│   └── vanilla-capacitor/
├── tests/
│   ├── unit/
│   ├── protocol/
│   ├── integration/
│   ├── native-ios/
│   ├── native-android/
│   └── fixtures/
├── docs/
│   ├── architecture/
│   ├── api/
│   ├── protocol/
│   ├── security/
│   ├── offline/
│   └── compatibility.md
├── package.json
├── pnpm-workspace.yaml
└── tsconfig.base.json
```

---

# 3. Technology baseline

| Concern | Recommendation |
|---|---|
| Language | TypeScript, strict mode |
| Runtime | Modern browser, Capacitor WebView, Node test runtime |
| Workspace | pnpm workspaces |
| Module format | ESM first; CJS only if required by supported consumers |
| Build | tsup or unbuild |
| HTTP abstraction | Fetch-compatible request/response ports |
| Browser HTTP | Fetch with credential support |
| Native HTTP | Capacitor HTTP |
| Native storage | SQLite plugin |
| Secret storage | Keychain / Android Keystore-backed plugin |
| Connectivity | Capacitor Network |
| Lifecycle | Capacitor App |
| Push | Capacitor Push Notifications |
| Files | Capacitor Filesystem and native camera integration |
| Tests | Vitest for unit tests; Node test runner or Vitest for integration |
| Device tests | Real iOS and Android devices/simulators |
| Documentation | Markdown and TypeDoc |
| Code generation | TypeScript compiler API or deterministic source emitter |

All platform libraries must be optional peers of the packages that use them. The core package must install and run without Capacitor.

---

# 4. Core public API

The API should use familiar TypeScript conventions while retaining 4D terminology. Avoid pretending to provide a complete local implementation of ORDA semantics where the REST API exposes only a subset.

## 4.1 Client creation

```ts
import { createFourD } from '@miyako/four-d';

const db = createFourD({
  baseUrl: 'https://server.example.com',
  restPath: '/rest',
  transport,
  auth: forceLogin(),
  session: {
    persist: true,
    reauthenticate: true,
  },
});

await db.connect();
```

A constructor/class facade MAY also be exported, but the factory is the preferred public entry point.

## 4.2 Configuration contract

```ts
export interface FourDConfig {
  baseUrl: string;
  restPath?: string;
  transport: HttpTransport;
  auth: AuthStrategy;
  cookieStore?: CookieStore;
  session?: SessionOptions;
  timeout?: {
    connectMs?: number;
    requestMs?: number;
  };
  security?: {
    requireHttps?: boolean;
    allowInsecureLocalhost?: boolean;
  };
  app?: {
    id?: string;
    name?: string;
    version?: string;
  };
  locale?: string;
  logger?: Logger;
}
```

Requirements:

- Normalize the base URL once.
- Reject unsupported URL schemes.
- Enforce HTTPS in production configurations by default.
- Permit HTTP only for explicit local development/test exceptions.
- Never log credentials, cookies, authorization headers or sensitive request bodies.
- Do not persist passwords in the core.
- Expose configuration validation before the first request.

## 4.3 Multiple contexts

The client should support isolated contexts for multiple servers, tenants, identities or environments.

```ts
interface FourDContextConfig {
  id: string;
  server: string;
  app?: { id: string; name?: string; version?: string };
  auth: AuthStrategy;
  locale?: string;
  offline?: OfflineProfile;
}
```

Each context owns its catalog, session, cookie namespace, identity, userInfo, entity-set handles, offline namespace, synchronization cursors and device registration.

Switching contexts MUST NOT leak session material, local records or pending operations between contexts.

## 4.4 Public facade

```ts
interface FourDClient {
  connect(): Promise<void>;
  disconnect(): Promise<void>;

  readonly state: ClientState;
  readonly auth: AuthManager;
  readonly ds: DataStore;

  catalog(options?: CatalogOptions): Promise<Catalog>;
  dataclass<T = unknown>(name: string): DataClass<T>;
  call<T>(name: string, args?: unknown[]): Promise<T>;
  singleton<T>(name: string): Singleton<T>;

  on(event: FourDEventName, listener: FourDEventListener): Unsubscribe;
}
```

The facade MUST expose raw protocol access through a deliberately named advanced API, not force users to bypass session and error handling with arbitrary fetch calls.

---

# 5. Context and lifecycle state machine

A context must have a formal state machine:

```text
unconfigured
    |
  probing
    |
 guest / authenticating
    |          |
 ready    pendingVerify
    |          |
 offlineReady denied
    |
 syncing
    |
 ready

ready -> expired -> authenticating
ready -> offlineReady -> syncing -> ready
any state -> disposed
```

Suggested state contract:

```ts
type ClientState =
  | { status: 'unconfigured' }
  | { status: 'probing' }
  | { status: 'guest'; userInfo?: Record<string, unknown> }
  | { status: 'authenticating' }
  | { status: 'pendingVerify'; statusText?: string }
  | { status: 'ready'; userInfo?: Record<string, unknown>; privileges?: unknown }
  | { status: 'offlineReady'; userInfo?: Record<string, unknown> }
  | { status: 'syncing'; progress?: SyncProgress }
  | { status: 'expired' }
  | { status: 'denied'; statusText?: string }
  | { status: 'disposed' };
```

State transitions must be observable without coupling the core to RxJS, Angular Signals or any UI framework. Provide a small subscription/event interface and optional framework-specific adapters.

A route guard should be able to distinguish authenticated, offline-capable, pending-verification and denied states without interpreting raw HTTP responses.

---

# 6. Transport, URI construction and protocol layer

## 6.1 Transport port

```ts
export interface HttpRequest {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  url: string;
  headers: Record<string, string>;
  body?: string | Uint8Array | ArrayBuffer;
  responseType?: 'json' | 'text' | 'binary';
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface HttpResponse<T = unknown> {
  status: number;
  headers: Record<string, string>;
  data: T;
}

export interface HttpTransport {
  send<T = unknown>(request: HttpRequest): Promise<HttpResponse<T>>;
  clearCookies?(url: string): Promise<void>;
}
```

The methods shown are the abstraction contract; each REST operation must use the method and body shape required by the verified 4D endpoint. Do not assume every operation needs every HTTP verb.

Provide:

- `FetchTransport` for browser/PWA and test environments.
- `CapacitorHttpTransport` for native iOS/Android.
- `CustomTransport` support for enterprise environments and tests.

## 6.2 Cookie port

```ts
export interface CookieStore {
  getCookies(url: string): Promise<string[]>;
  setCookies(url: string, cookies: string[]): Promise<void>;
  clear(url: string): Promise<void>;
}
```

The implementation must account for historical `WASID4D` and modern 4D web-session cookie names such as `4DSID_…`, without hard-coding a single cookie name as the only possible session identifier.

Requirements:

- Parse `Set-Cookie` attributes correctly.
- Respect domain, path, expiry and Max-Age.
- Preserve multiple cookies.
- Send applicable cookies on every native request.
- Handle redirects without losing session state.
- Serialize cookie updates to avoid concurrent response races.
- Clear the correct origin/context on logout.
- Test iOS and Android independently.

Do not assume WebView cookie storage and native HTTP cookie storage are shared. Do not assume `credentials: 'include'` solves native persistence.

For browser deployments, the 4D server must be configured for credentialed CORS with explicit allowed origins. Wildcard origins are not compatible with credentialed requests.

## 6.3 URI builder

All REST URLs must be generated by a central URI builder. No package should hand-assemble REST URLs independently.

The builder must:

- Encode path segments separately from query parameters.
- Preserve 4D case-sensitive names.
- Correctly encode parentheses, commas, spaces, Unicode and reserved characters.
- Serialize `$params` as the exact JSON-array representation expected by the endpoint.
- Avoid double-encoding.
- Preserve existing query parameters when adding SDK parameters.
- Be covered by golden tests.

The builder must support the documented endpoint families used by the SDK, including:

- `/rest/$catalog` and catalog subresources.
- `/rest/{DataClass}`.
- `/rest/{DataClass}({key})`.
- Entity-set paths.
- Class-function paths.
- `$upload` and media paths.
- Mobile companion endpoints where enabled.

## 6.4 Query options

```ts
export interface QueryOptions {
  filter?: string;
  params?: unknown[];
  orderBy?: string;
  skip?: number;
  top?: number;
  attributes?: string[];
  expand?: string[];
  distinct?: string[];
  compute?: string;
  asArray?: boolean;
}
```

Support the relevant REST options, subject to per-version compatibility verification:

- `$filter`
- `$params`
- `$orderby`
- `$skip`
- `$top` and/or `$limit`
- `$attributes`
- `$expand`
- `$distinct`
- `$compute`
- `$asArray`

The SDK is a REST query builder, not a replacement query engine. It must not reinterpret or silently rewrite arbitrary 4D filter expressions.

Parameterized values must be encoded safely. Never interpolate user input into a filter string without a documented escaping strategy. Named parameters in the public API MAY be converted to the positional representation accepted by the server, but that conversion must be deterministic and tested.

---

# 7. Catalog and schema metadata

On connection, the client should retrieve the REST catalog and cache it per context.

Required capabilities:

- Fetch the full catalog.
- Fetch supported catalog subresources.
- Enumerate exposed DataClasses.
- Describe attributes, types, keys and relations where exposed.
- Describe exposed class functions and their metadata where exposed.
- Describe singletons where exposed.
- Preserve unknown catalog fields for forward compatibility.
- Cache raw catalog JSON as well as normalized metadata.
- Calculate a deterministic catalog/schema hash.

Catalog metadata is authoritative only for what the server exposes to the current session. It must not be treated as a complete database schema.

When catalog access changes due to privileges or server structure, invalidate dependent generated/runtime metadata appropriately.

A catalog hash must be stored with generated code and offline schema metadata. A mismatch at connect time must trigger a clear drift event and an explicit migration/resync policy rather than silently using incompatible local records.

---

# 8. DataStore, DataClass, entities and selections

## 8.1 DataStore

The DataStore facade exposes:

- Catalog and metadata.
- Dataclass access.
- Datastore class functions.
- Singletons.
- Shared session/context state.

Example:

```ts
const employees = db.dataclass<Employee>('Employees');
const stats = await db.call('getDashboardStatistics', [2026]);
```

## 8.2 DataClass

```ts
interface DataClass<T> {
  query(options?: QueryOptions): QueryBuilder<T>;
  get(key: string | number, attributes?: string[]): Promise<Entity<T>>;
  create(values: Partial<T>): Promise<Entity<T>>;
  save(entity: Entity<T> | object | object[], options?: SaveOptions): Promise<unknown>;
  delete(key: string | number): Promise<void>;
  deleteWhere(filter: string, params?: unknown[]): Promise<void>;
  call<R>(functionName: string, args?: unknown[]): Promise<R>;
  pages(options?: QueryOptions): AsyncIterable<EntityPage<T>>;
  compute(attribute: string, operation: ComputeOperation, options?: QueryOptions): Promise<number>;
}
```

The exact endpoint and payload for each operation must follow the 4D REST contract and the relevant compatibility tests.

## 8.3 Entity model

An entity must preserve 4D metadata, including where returned:

- `__KEY`
- `__STAMP`
- `__TIMESTAMP`
- `__STATUS`
- `__deferred`
- `uri`

The entity wrapper should track:

- DataClass identity.
- Key and stamp.
- Loaded attributes.
- Original values.
- Dirty attributes.
- Loaded/deferred relationships.
- Entity lifecycle state.
- Context ownership.

Example:

```ts
const employee = await db.dataclass<Employee>('Employees').get(22);
employee.set('salary', 42000);
await employee.save();
await employee.relation('employer').load();
```

Computed and alias attributes should be read-only where catalog metadata identifies them as such. Blob and picture attributes should be represented as lazy resources, not assumed to be ordinary strings.

## 8.4 EntitySelection

Provide a selection abstraction for fetched result collections. It should expose entities, count/paging metadata, iteration and refresh behavior.

The selection abstraction must distinguish:

- A one-time REST result.
- A server-side entity set.
- A local offline query result.

These are not interchangeable.

## 8.5 Entity sets

Entity sets are server-side cached selections, not offline persistence.

Support the verified lifecycle:

1. Create a set through the relevant `$method=entityset` request.
2. Read the returned entity-set identifier/URI.
3. Page through the set.
4. Release it through the relevant release method.
5. Recreate it using saved filter/order information if it expires.

Use `try/finally` so entity sets are released after iteration, including errors and cancellation. A context switch or logout must release outstanding sets when possible.

Do not assume a set remains valid indefinitely. Handle expiry and recreation explicitly.

## 8.6 Writes and atomic operations

Support create/update through the appropriate `$method=update` request and deletion through `$method=delete`, following the server's actual request contract.

Support arrays and atomic behavior where the endpoint/version supports it, including `$atomic` where verified.

For optimistic concurrency:

- Preserve the entity stamp.
- Send the expected stamp on update.
- Recognize stale-stamp responses.
- Raise a typed conflict or return a structured operation result.
- Never silently overwrite a concurrent server update.

The supplied prototype notes that REST deletion may not enforce a stamp in the same way as update. If offline deletion requires conflict protection, perform a pre-delete version check and document that this narrows but does not eliminate the race unless the server companion provides stronger semantics.

## 8.7 Class functions and singletons

Class functions are first-class SDK operations, not an escape hatch.

Support:

- Datastore class functions.
- DataClass class functions.
- Entity class functions.
- EntitySelection class functions where supported.
- Singleton functions.

Function calls must preserve positional argument arrays and the endpoint-specific request body shape. Do not convert positional parameters into object properties unless the server function contract explicitly expects an object argument.

Example:

```ts
await db.dataclass('Employees').call('getByDepartment', [10]);
await db.singleton('Billing').call('issueInvoice', [orderKey]);
```

Normalize only documented response envelopes. Preserve raw response access for advanced users.

---

# 9. Authentication and session management

Authentication is a central subsystem and must be implemented as strategies behind one interface.

## 9.1 Authentication strategy interface

```ts
export interface AuthStrategy {
  login(rest: RestClient, credentials: unknown): Promise<AuthResult>;
  logout?(rest: RestClient): Promise<void>;
  headers?(): Record<string, string>;
}

export interface AuthResult {
  userInfo?: Record<string, unknown>;
  privileges?: unknown;
  pendingVerify?: boolean;
  statusText?: string;
}
```

## 9.2 Modern force-login

Target the modern 4D force-login model, identified in the studies as available from 4D 20 R6 onward.

Expected flow:

1. Establish the initial REST session as permitted by server configuration.
2. Call the exposed `authentify()` datastore class function through the catalog endpoint.
3. Pass credentials using the exact body structure expected by the server function.
4. Server code validates credentials and invokes `Session.setPrivileges()`.
5. Reuse the established session cookie for subsequent requests.

The client must treat authentication as successful only when the server result explicitly indicates success. A returned string or arbitrary object must not be accepted as proof of authentication.

The sample server component in the archive is illustrative. Production code must use an appropriate password hashing/verification scheme and must never store plaintext passwords.

## 9.3 Legacy directory login

Support legacy `$directory/login` where required by older servers.

The implementation must use the documented header names and session-length behavior for the targeted 4D version. The studies identify `username-4D`, `password-4D` and `session-4D-length`.

Credentials must be transmitted only over HTTPS. This strategy should be clearly marked as legacy and should not be selected automatically without an explicit compatibility decision.

## 9.4 Go Mobile-style authentication

Go Mobile email/device authentication is not automatically equivalent to ordinary REST authentication.

The official mobile authentication lifecycle includes application/device/team/language/custom parameters and can return `userInfo`, `success`, `statusText` and `verify`. A pending verification response must map to `pendingVerify`, not `ready`.

Implement this as an optional strategy only where the backend exposes the required compatible endpoints or companion component. The prototype's `$authenticate` / `$logout` mobileapp paths are provisional until validated against the relevant official SDK/backend behavior.

The SDK must not claim Go Mobile parity when only force-login or directory login is configured.

## 9.5 Custom authentication

Allow application-defined strategies for OTP, OAuth, QR-based authentication, SSO or tenant-specific handshakes.

Custom strategies must still use the core session manager and cookie lifecycle.

## 9.6 Session rules

- Reuse a session. Creating unnecessary sessions can exhaust 4D client/session capacity.
- Store only opaque session material when persistence is required.
- Never persist credentials in localStorage, Preferences or ordinary SQLite tables.
- Use Keychain/Keystore-backed storage for secrets.
- Reauthentication must be single-flight: concurrent expired requests share one authentication attempt.
- Replay only operations known to be safe to replay.
- Reads may be retried once after successful reauthentication.
- Writes must not be blindly replayed after an ambiguous network failure.
- Clear cookies and context-owned secret material on logout.
- Distinguish unauthorized responses from session-capacity exhaustion.

The studies identify HTTP 401 as unauthorized and 402 as no session available/session limit. Confirm this mapping per supported 4D version and preserve raw status information.

---

# 10. Error model

Expose typed errors with a common base class.

```ts
type FourDErrorKind =
  | 'network'
  | 'auth'
  | 'pendingVerify'
  | 'sessionLimit'
  | 'notFound'
  | 'conflict'
  | 'offline'
  | 'catalogChanged'
  | 'rejected'
  | 'server'
  | 'protocol'
  | 'cancelled';

class FourDError extends Error {
  kind: FourDErrorKind;
  httpStatus?: number;
  serverErrors?: unknown[];
  response?: unknown;
  retryable: boolean;
}
```

Named subclasses SHOULD include:

- `FourDNetworkError`
- `FourDAuthError`
- `FourDPendingVerifyError`
- `FourDSessionLimitError`
- `FourDNotFoundError`
- `FourDConflictError`
- `FourDOfflineError`
- `FourDCatalogChangedError`
- `FourDServerError`
- `FourDProtocolError`

Error mapping must inspect both HTTP status and 4D response envelopes such as `__ERRORS` and `__STATUS`. A `__STATUS` response may represent an operation-level failure such as a stale stamp and must not be discarded or automatically converted into a generic HTTP exception.

Every error must retain the original status, response body and server error codes for diagnostics.

---

# 11. Media, pictures, blobs and uploads

Support `$upload` and media retrieval as separate protocol capabilities.

Requirements:

- Upload binary and picture content using the endpoint-specific request format.
- Return the server-issued upload identifier.
- Allow upload identifiers to be referenced by subsequent entity updates.
- Support progress and cancellation in the Capacitor adapter.
- Download deferred picture/blob resources through the authenticated transport.
- Cache media locally when offline profiles request it.
- Never assume an HTML `<img>` request can access a native HTTP cookie jar.
- Avoid embedding large base64 payloads in ordinary entity JSON or logs.

The prototype's base64 transport is a starting point, not a required public API. The implementation should prefer binary buffers/streams where supported and normalize platform differences behind the media layer.

---

# 12. Capacitor integration

The Capacitor package provides platform implementations of core ports.

## 12.1 Native transport

Use Capacitor HTTP or a thin native plugin where necessary. Native HTTP avoids WebView CORS limitations but introduces separate cookie and binary-response behavior that must be normalized.

Verify:

- `Set-Cookie` and cookie persistence.
- Cookie forwarding on every request.
- Redirect behavior.
- TLS validation.
- Request timeouts.
- Binary and multipart payloads.
- Response normalization.
- Concurrent request behavior.
- iOS and Android differences.

Do not assume the native cookie store and WebView cookie store are interchangeable.

## 12.2 Platform adapters

| Concern | Adapter |
|---|---|
| HTTP | Capacitor HTTP |
| Cookies | Capacitor/native cookie facilities plus core cookie abstraction |
| Secrets | Keychain/Keystore-backed secure storage |
| Structured local data | SQLite |
| Connectivity | Capacitor Network |
| App foreground/background | Capacitor App |
| Push | Capacitor Push Notifications |
| File access | Capacitor Filesystem |
| Camera/media capture | Camera plugin or application-provided adapter |

The SDK should consume interfaces so applications can replace plugins.

## 12.3 Lifecycle behavior

- On app resume, revalidate or lazily reopen the server session.
- On network loss, transition to `offlineReady` only if an appropriate local profile exists.
- On network regain, schedule synchronization.
- On backgrounding, persist outbox and local state transactionally.
- Do not depend on background execution being guaranteed by iOS or Android.
- Push notifications may trigger a refresh, but the app must remain correct if pushes are delayed, duplicated or not delivered.

## 12.4 Bootstrap example

```ts
const platform = await FourDCapacitor.create({
  databaseName: 'customer-app',
});

const db = createFourD({
  baseUrl,
  transport: platform.transport,
  cookieStore: platform.cookies,
  auth: forceLogin(),
});

const offline = createOfflineClient({
  client: db,
  store: platform.sqlite,
  connectivity: platform.connectivity,
  scopes,
});
```

---

# 13. Offline architecture

Offline support is a separate package and must not be conflated with server-side entity sets.

The package implements a local data mirror and a durable operation outbox.

## 13.1 Offline modes

Declare behavior per DataClass:

| Mode | Behavior |
|---|---|
| `none` | Online only; fail clearly when offline |
| `cache` | Read-through cache with TTL |
| `snapshot` | Download a filtered snapshot; read-only offline |
| `mirror` | Snapshot plus supported queued writes and synchronization |

Example:

```ts
const offlineProfile = {
  Employee: {
    mode: 'mirror',
    filter: 'employer.name = :1',
    params: (userInfo) => [userInfo.company],
    attributes: ['ID', 'firstName', 'lastName', 'employer'],
  },
  Company: { mode: 'snapshot' },
  AuditLog: { mode: 'cache', ttlMs: 60 * 60 * 1000 },
  Salary: { mode: 'none' },
};
```

Filters must be scoped to the authenticated user's authorized data. Client-side filters are not a security boundary. The server must enforce access control.

## 13.2 Storage ports

```ts
export interface Store {
  get<T>(collection: string, key: string): Promise<T | undefined>;
  all<T>(collection: string): Promise<T[]>;
  apply(mutations: StoreMutation[]): Promise<void>;
}

export interface SecretStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export interface Connectivity {
  online(): Promise<boolean>;
  onChange(listener: (online: boolean) => void): Unsubscribe;
}
```

`apply()` MUST be atomic. The local entity update and corresponding outbox insertion must occur in the same transaction.

Use SQLite for structured data and outbox records. Preferences are suitable only for small non-sensitive settings, not relational/queryable data.

## 13.3 Logical schema

A normalized SQLite implementation may use multiple tables; the following is the minimum logical model:

```text
context
  context_id, server_id, app_id, identity_id, catalog_hash

entity
  context_id, data_class, key, stamp, json, deleted, updated_at

outbox
  id, context_id, sequence, kind, data_class, key,
  payload, base_values, base_stamp, state, attempts, error

blob
  context_id, data_class, key, attribute, local_uri, mime, version

sync_cursor
  context_id, data_class, scope_hash, global_stamp, updated_at

metadata
  context_id, key, value
```

Every table must be context/identity scoped. A user change must never expose another user's mirror.

## 13.4 Local writes

Support explicitly:

- Create.
- Update.
- Delete.
- Declared queueable actions.

A local create receives a temporary key such as `tmp:<uuid>`. When the server assigns a real key, the SDK must atomically re-key the entity and rewrite references in dependent outbox operations and related local records.

Updates must capture the base values and base stamp needed for conflict detection.

A create MAY declare an idempotency attribute. If the request outcome is ambiguous, the sync engine can query by that unique attribute before attempting a retry. Without a server-supported idempotency mechanism, an ambiguous create must enter an `unknown` state rather than risk duplication.

## 13.5 Outbox operation states

```text
pending -> sending -> completed (removed)
                  -> pending (safe retry)
                  -> unknown
                  -> conflict
                  -> failed
```

`unknown` means the request may have reached the server but the client did not receive a reliable result. It must not be retried automatically unless the operation is known to be idempotent.

Operations affecting the same entity must preserve order. A failed operation must not block unrelated entities.

The supplied prototype implements this ordering and state model and should be used as a starting point, with additional transactional and real-server testing.

## 13.6 Synchronization sequence

Default sync sequence:

1. Check connectivity.
2. Acquire a single-flight sync lock per context.
3. Push eligible outbox operations in sequence order.
4. Stop or mark operations appropriately when a dependency fails.
5. Refresh catalog metadata and compare schema hash.
6. Pull each configured DataClass scope.
7. Apply remote changes transactionally.
8. Reconcile deletions and rows that have left the configured filter.
9. Persist cursors only after successful page application.
10. Emit progress and completion events.

The engine must be resumable after process termination.

## 13.7 Change detection limitations

Plain REST does not, by itself, define a universal change feed with reliable tombstones. The SDK must explicitly support three synchronization tiers:

**Tier 1 — Full or filtered refresh**

- Always available where the REST query operations are available.
- Page through the selected data.
- Reconcile local keys against the downloaded set.
- More expensive for large datasets.

**Tier 2 — Stamp/timestamp polling**

- Use a suitable exposed attribute where available.
- Use `__GlobalStamp` only when the server actually exposes and supports it for the target DataClass.
- Reconcile deletions through an available server mechanism or key comparison.
- Store a scope/schema hash with each cursor.
- Reset the cursor and reload when the filter, attributes or catalog changes.

**Tier 3 — Companion change log**

- Companion records inserts, updates and deletes.
- Exposes a stable `mobileChanges(since)`-style function.
- Returns ordered changes and tombstones.
- Provides a documented cursor contract.
- This is the preferred scalable approach for true incremental synchronization.

The prototype's use of `__DeletedRecords` and `__GlobalStamp` is provisional until validated against the target 4D server schema and behavior. Do not assume these are universally available.

## 13.8 Conflict handling

Provide per-profile policies:

- `manual`
- `server-wins`
- `client-wins`
- Custom merge callback

For updates, use three-way comparison:

- Base value when the client edited the record.
- Current server value.
- Desired client value.

If the server changed a different field, a safe merge may be possible. If both sides changed the same field, create a conflict unless the selected policy says otherwise.

A conflict record must expose local values, server values, base values, stamps and a resolution API.

For deletes, document the limitations of preflight stamp checks. For actions and creates, use idempotency keys or unknown-result handling.

## 13.9 Pending actions

Class functions may be queued only when the application explicitly declares them queueable.

```ts
interface ActionDefinition {
  name: string;
  dataClass?: string;
  queueable: boolean;
  idempotent?: boolean;
  parameters: ActionParameter[];
  runWhen?: 'online-only' | 'after-pending' | 'queue';
}
```

Payments, irreversible operations and other unsafe actions must be online-only unless the server defines an idempotent transaction protocol.

Queued actions must preserve ordering relative to relevant entity mutations.

## 13.10 Identity changes and logout

On identity change:

- Stop synchronization.
- Do not reuse the previous user's context.
- Require pending changes to be synchronized, exported or explicitly discarded.
- Wipe or quarantine the previous identity's mirror.
- Clear context-scoped secrets and cookies.
- Create a new isolated offline namespace.

Logout must not silently discard unsent writes. Require an explicit `discardPending` decision or a successful synchronization.

---

# 14. Optional 4D companion component

The companion component is a strategic extension, not a mandatory dependency for basic REST functionality.

Its purpose is to expose mobile-oriented behavior through ordinary, documented REST class functions.

## 14.1 Responsibilities

- Adapt email/guest/device authentication to REST.
- Return `userInfo`, `success`, `statusText` and verification state.
- Assign privileges using `Session.setPrivileges()`.
- Register device metadata and push tokens.
- Expose application-specific action definitions where desired.
- Provide an incremental change log with deletion tombstones.
- Expose stable sync cursor semantics.
- Optionally expose app configuration and onboarding metadata.

## 14.2 Authentication contract

The companion must define a stable request/response schema. It must not depend on undocumented assumptions about native SDK payloads.

Conceptual response:

```json
{
  "success": true,
  "statusText": "",
  "verify": false,
  "userInfo": {
    "userId": "123",
    "company": "Example"
  }
}
```

A pending verification response must be distinguishable from invalid credentials.

The component must validate all input server-side and apply privileges before protected data is exposed.

## 14.3 Change-log contract

Conceptual change record:

```json
{
  "cursor": 10500,
  "changes": [
    {
      "dataClass": "Employees",
      "key": "42",
      "operation": "update",
      "stamp": 10498
    },
    {
      "dataClass": "Employees",
      "key": "43",
      "operation": "delete",
      "stamp": 10500
    }
  ],
  "hasMore": false
}
```

This is a proposed companion contract, not an existing 4D REST response format. Define cursor ordering, retention, authorization, paging and replay guarantees before implementation.

## 14.4 Server-side security

- Never trust client-supplied userInfo or tenant identifiers.
- Derive authorized scope from the authenticated server session.
- Validate device registration ownership.
- Protect change-log endpoints with the same privileges as underlying data.
- Do not expose deleted primary keys to unauthorized users.
- Use secure password hashing and verification.
- Keep audit logs for authentication, device registration and sensitive actions.

---

# 15. Code generation

`@miyako/four-d-codegen` generates typed TypeScript from the live REST catalog or a saved catalog snapshot.

## 15.1 CLI

Proposed command:

```bash
npx four-d generate \
  --url https://server.example.com/rest/$catalog/$all \
  --out src/generated/four-d \
  --format typescript
```

Authentication options must avoid placing passwords in shell history. Support environment-based credentials, secure prompts or a pre-authenticated session mechanism.

## 15.2 Generated artifacts

- Dataclass interfaces.
- Entity types.
- Attribute metadata.
- Relation types.
- Dataclass tokens.
- Exposed function signatures where metadata is available.
- Singleton declarations where available.
- Catalog hash and source metadata.
- Optional runtime schema descriptors.

## 15.3 Type mapping

The generator must:

- Preserve exact 4D names and case.
- Map only catalog-supported types.
- Mark nullable fields accurately where known.
- Treat relations as relation/deferred resource types.
- Treat picture/blob fields as lazy resources.
- Mark computed/alias fields read-only where identified.
- Avoid inventing function argument types absent from metadata.
- Support user-supplied supplemental schema metadata for gaps.

Generated output must be deterministic. Running the generator twice against the same catalog and options must produce identical output.

## 15.4 Drift detection

At runtime, compare the server catalog hash with the generated schema hash.

If changed:

- Emit `catalogChanged`.
- Identify affected DataClasses where possible.
- Do not silently coerce incompatible offline records.
- Offer an explicit regenerate/migrate/resync workflow.

---

# 16. Framework and Ionic integrations

Framework packages must remain thin wrappers around the core.

## 16.1 Angular

Provide:

- `provideFourD()`.
- Injectable client/context access.
- Authentication guards.
- Resolvers where useful.
- Signals or RxJS observable adapters.
- Optional Ionic standalone components.
- Pipes/formatters for catalog metadata.

## 16.2 React

Provide:

- Context/provider.
- `useFourD()`.
- `useFourDState()`.
- `useDataClass()` or query hooks.
- Subscription cleanup and cancellation.

## 16.3 Vue

Provide:

- Plugin/provider.
- `useFourD()`.
- Reactive state/composables.
- Query lifecycle integration.

## 16.4 Optional headless UI kit

Keep UI components optional and headless-first. Potential components:

- Login form.
- Pending-verification screen.
- Server/context picker.
- Sync status indicator.
- Pending task list.
- Conflict resolver.
- Catalog-driven detail form.
- Relation picker.
- Picture/blob field.
- Choice-list and date/boolean formatters.

Do not require an application to use the UI kit to use the SDK.

---

# 17. Push notifications and device registration

Push is a synchronization hint, not a reliable transport for data changes.

Requirements:

- Register device token through the companion or configured application endpoint.
- Associate token with context, authenticated identity and platform.
- Support token refresh.
- Support device unregister.
- Treat data push as a request to synchronize, not as proof that local data is current.
- Handle duplicate, delayed and missed notifications.
- Respect platform permission states.
- Do not block normal app operation when push permission is denied.

A payload may indicate a `dataSynchro` event or relevant DataClass, but the client must still retrieve authorized changes from the server.

---

# 18. Onboarding and deep links

Support optional onboarding through a QR code or deep link containing a server URL and application identifier.

Example conceptual link:

```text
myapp://connect?server=https%3A%2F%2Fserver.example.com&appId=field
```

Requirements:

- Validate scheme and host.
- Require HTTPS except explicitly allowed development endpoints.
- Never embed credentials or session cookies.
- Display the destination server before accepting an untrusted configuration.
- Support tenant/environment selection.
- Provide a safe way to revoke or replace a configured server.

The prototype's generic deep-link parser is only a starting point; production parsing must validate and normalize all fields.

---

# 19. Security requirements

Security is a release blocker, not a later enhancement.

- HTTPS required in production.
- No passwords in logs, telemetry, crash reports or persistent ordinary storage.
- No cookies or tokens in localStorage.
- Secure storage for persistent session secrets.
- Context and identity isolation for all local data.
- Server-side authorization is authoritative.
- Never treat client-side filters as access control.
- Redact sensitive headers and payload fields.
- Provide logout and secure local wipe behavior.
- Validate deep links and server URLs.
- Protect uploads and local media.
- Handle TLS errors securely; do not provide a production option that disables certificate validation.
- Make data retention and local wipe behavior configurable and documented.
- Do not silently replay non-idempotent writes after ambiguous failures.

---

# 20. Testing and protocol compatibility

A mocked REST server tests client logic, not 4D protocol correctness. Real-server tests are mandatory.

## 20.1 Test layers

| Layer | Purpose |
|---|---|
| Unit | URI builder, query serialization, state machine, errors |
| Contract fixtures | Exact request/response envelope verification |
| Mock server | Offline logic, retry behavior, conflict scenarios |
| 4D integration | Actual REST behavior and server version compatibility |
| iOS device | Native HTTP, cookies, storage, lifecycle |
| Android device | Native HTTP, cookies, storage, lifecycle |
| Security | Session expiry, privilege enforcement, secret handling |
| End-to-end | Ionic sample workflows |

## 20.2 Reference server

Maintain a reproducible reference 4D project with:

- Seeded DataClasses and relations.
- Authentication users and privilege profiles.
- Exposed datastore/dataclass/entity functions.
- Singletons where applicable.
- Picture/blob fields.
- Test records for concurrency and deletion.
- Optional companion component.
- Repeatable reset scripts.

Use the same reference project and fixtures for `4d-flutter` and `4d-ionic` wherever the protocol semantics overlap.

## 20.3 Compatibility ledger

Maintain `docs/protocol/compatibility.md`.

Each feature entry must include:

- Feature and endpoint.
- Tested 4D Server version.
- Configuration prerequisites.
- Platform/transport.
- Fixture or test identifier.
- Evidence state.
- Known limitations.

Initial ledger:

| Feature | Initial status |
|---|---|
| URI construction | Implemented; verify against server |
| Catalog discovery | Implemented in prototype; verify |
| Guest session | Provisional |
| Force login | Implemented in prototype; verify |
| Legacy directory login | Provisional |
| iOS cookie persistence | Pending device verification |
| Android cookie persistence | Pending device verification |
| DataClass query | Implemented in prototype; verify |
| Entity get/update/delete | Implemented in prototype; verify |
| Entity sets | Implemented in prototype; verify |
| Class functions | Implemented in prototype; verify |
| Atomic operations | Pending |
| Upload/media | Implemented in prototype; verify |
| Offline mirror | Prototype; logic tests exist |
| Global-stamp sync | Provisional; server schema dependent |
| Deleted-record sync | Provisional; server schema dependent |
| Go Mobile authentication | Server extension/compatibility verification required |
| Push registration | Companion/application endpoint required |

Never upgrade a status to Verified based only on a mock server or a successful TypeScript unit test.

## 20.4 Required protocol cases

At minimum, test:

- Unicode and reserved characters in DataClass names/keys where valid.
- `$params` with quotes, backslashes, nulls, arrays and nested values.
- Empty result sets.
- Partial attribute projections.
- Deferred relationships.
- Missing/expired entity sets.
- Entity-set release after exceptions.
- Stale entity stamps.
- 401 and session-limit responses.
- Parallel expired requests.
- Lost response after create/update.
- Upload success/failure.
- Binary media retrieval.
- Catalog schema changes.
- User/context switch with pending operations.
- Offline create followed by update/delete.
- Same-field and different-field concurrent edits.
- Deletion while offline.
- Process termination during sync.

---

# 21. Development milestones and acceptance criteria

## M0 — Repository and protocol foundation

Deliver:

- Monorepo and package build.
- Strict TypeScript configuration.
- Core ports and dependency rules.
- URI builder.
- Error model.
- Compatibility ledger.
- Reference-server project plan.

Acceptance:

- Core builds without Angular, Ionic or Capacitor installed.
- URI builder golden tests pass.
- No package-level circular dependencies.
- CI runs lint, typecheck and unit tests.

## M1 — Core REST vertical slice

Deliver:

- Transport abstraction.
- Cookie/session lifecycle.
- Catalog fetch/cache.
- Force-login strategy.
- Legacy login strategy where required.
- DataClass query/get/save/delete.
- Basic typed errors.
- One Ionic demo listing and editing a DataClass.

Acceptance:

- A real reference server can be connected.
- Authentication and session reuse are verified.
- A record can be queried, read, updated and deleted.
- Session expiry is handled without creating a login storm.
- Browser and native transport behavior are separately documented.

## M2 — ORDA completeness

Deliver:

- Entity and EntitySelection abstractions.
- Relationship loading.
- Entity sets and release.
- Datastore/DataClass/entity/singleton functions.
- Atomic operations where supported.
- Compute operations.
- Upload and media retrieval.

Acceptance:

- Each operation has request/response fixtures.
- Real-server tests cover each supported endpoint.
- Unsupported/version-dependent behavior is explicit.

## M3 — Capacitor platform package

Deliver:

- Native HTTP transport.
- Cookie persistence and cleanup.
- Secure storage adapter.
- SQLite adapter.
- Connectivity and lifecycle integration.
- iOS and Android sample apps.

Acceptance:

- Session survives supported app restarts.
- Cookie handling passes native tests on both platforms.
- Logout clears the correct context.
- Offline local records remain available after process restart.

## M4 — Developer experience and code generation

Deliver:

- Catalog-driven codegen.
- Generated types and tokens.
- Angular, React and Vue wrappers.
- Ionic examples.
- Documentation and API reference.

Acceptance:

- Same generated output for repeated runs against the same catalog.
- Framework wrappers do not duplicate protocol logic.
- Examples build independently.

## M5 — Offline foundation

Deliver:

- SQLite local mirror.
- Snapshot/cache/mirror modes.
- Atomic outbox.
- Temporary keys and re-keying.
- Retry and unknown-result states.
- Conflict detection and resolution.
- Full refresh/reconciliation.

Acceptance:

- Offline create/update/delete works in a test scenario.
- No duplicate create on ambiguous retry when idempotency is configured.
- Non-idempotent unknown operations are not silently replayed.
- Context/identity isolation tests pass.
- Logout requires explicit handling of pending changes.

## M6 — Companion and advanced mobile parity

Deliver:

- 4D companion component.
- Mobile email/guest/verification authentication adapter.
- Device and push registration.
- Change-log endpoint with tombstones.
- Queueable action declarations.
- Push-triggered sync.
- Advanced formatters and onboarding.

Acceptance:

- Companion contract documented and versioned.
- Authorization tests cover every companion endpoint.
- Incremental sync handles updates, deletions and cursor expiry.
- Go Mobile parity claims are limited to verified capabilities.

---

# 22. Release and maintenance strategy

## 22.1 Versioning

Use semantic versioning independently for each published package, with coordinated release notes for compatible package sets.

- Major: breaking public API or storage/protocol contract changes.
- Minor: backward-compatible features.
- Patch: fixes and compatible corrections.

Persisted offline schema changes require explicit migration handling and must be called out in release notes.

## 22.2 4D version support

Publish a tested compatibility matrix, not an unqualified claim of support for every 4D release.

For each SDK release, record:

- Minimum tested 4D version.
- Latest tested 4D version.
- Force-login behavior.
- Legacy login behavior.
- Catalog differences.
- Native platform results.
- Known server configuration requirements.

When new 4D documentation or releases appear, update the protocol ledger, add fixtures/tests, then update implementation. Do not infer support merely from a new server version number.

## 22.3 Relationship with `4d-flutter`

Maintain a shared conceptual protocol specification, reference server and fixtures.

Share:

- Endpoint semantics.
- Authentication scenarios.
- Session lifecycle expectations.
- Error classifications.
- Query serialization cases.
- Entity-set lifecycle tests.
- Offline synchronization scenarios where the server contract is shared.
- Compatibility evidence.

Do not attempt to share Dart and TypeScript source code. Implement idiomatically in each language.

---

# 23. Definition of done

The project is not considered production-ready until all of the following are true:

1. Core is framework- and platform-independent.
2. Browser and native transports work against a real 4D Server.
3. Session cookies are reliably reused and isolated by context.
4. Authentication strategies have explicit, tested contracts.
5. Supported ORDA operations have real-server fixtures.
6. Entity-set lifecycle is safe under errors and cancellation.
7. Typed errors preserve server diagnostics.
8. Upload and media operations work through authenticated transport.
9. Offline storage is transactional and identity-scoped.
10. Outbox operations preserve ordering and handle ambiguous outcomes safely.
11. Conflict resolution is explicit and testable.
12. Sync limitations without a companion are documented honestly.
13. Catalog drift cannot silently corrupt offline data.
14. iOS and Android native tests pass.
15. Security review confirms no plaintext credentials or session secrets in ordinary storage/logs.
16. Compatibility ledger identifies exactly what is verified for each supported 4D version.
17. Documentation includes working Angular, React, Vue and plain TypeScript examples.

---

# 24. Final implementation recommendation

Create a separate `4d-ionic` repository and build the framework-independent core first.

The first public deliverable should be:

`@miyako/four-d` — a general-purpose TypeScript 4D REST/ORDA SDK.

Then publish:

- `@miyako/four-d-capacitor`
- `@miyako/four-d-offline`
- `@miyako/four-d-codegen`
- `@miyako/four-d-angular`
- `@miyako/four-d-react`
- `@miyako/four-d-vue`
- `@miyako/four-d-ionic`

The most consequential product decision is the boundary between stock REST and the optional 4D companion component. The core SDK must work against stock REST for the operations the server exposes. Go Mobile-style identity/verification workflows and robust incremental synchronization must be presented as companion-backed capabilities unless verified otherwise.

The most consequential engineering decision is to make the compatibility ledger and reference-server tests first-class project assets. They are what will keep this SDK, its offline engine and the Dart sibling aligned with actual 4D behavior as the server evolves.
