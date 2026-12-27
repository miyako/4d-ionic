# Compatibility ledger

| State | Meaning |
|---|---|
| **Verified** | Observed against a real 4D Server (and, for native rows, in a real simulator or device) by a repeatable test |
| **Implemented, unverified** | Code and unit tests exist; never run against the real thing |
| **Provisional** | Works in the tested setup, but depends on behaviour that is undocumented or not fully explored |
| **Unsupported** | Known not to work |
| **Server extension required** | Needs the [companion](companion-contract.md) or your own 4D code |

**Tested server:** 4D Server 21.2 (build 100711) on macOS, project mode, scalable sessions, `forceLogin`, HTTP on localhost. No other version was tested; 21.2 is both the minimum and the latest tested version.

**Tests.** `P:name` is a recorded exchange, `tests/fixtures/protocol/21.2/name.json`. It ran live in `a-protocol.test.ts` and is replayed by `pnpm test`. `B` and `C` are `tests/integration/b-session.test.ts` and `c-offline.test.ts`. `N` is the native suite, `examples/vanilla-capacitor/src/native-tests.ts`. Unless a row says otherwise, the transport is `FetchTransport` in Node with cookies managed by the SDK.

## Requests

| Feature | Endpoint | Test | State | Limits |
|---|---|---|---|---|
| URIs, reserved characters, Unicode | all | P:unicode-keys, P:query-params, `uri.test.ts` | Verified | Keys that contain `)` or `,` cannot be addressed by path; the SDK reads them with a `===` filter |
| Catalog | `$catalog/$all`, `$catalog/{class}` | P:catalog-dataclass | Verified | Guests see an incomplete catalog |
| Session information | `$info` | P:info | Verified | 401/1651 without a login |
| Entity, projection | `{class}(key)`, `/{attributes}` | P:entity-get, P:entity-projection, P:entity-missing | Verified | |
| Query, order, paging | `$filter $params $orderby $skip $top` | P:query, P:query-params, P:query-empty, P:query-invalid | Verified | `=` treats `@` as a wildcard, `===` does not. Null never matches as a parameter: write `= null` (P:query-null) |
| Distinct, compute, plain rows | `$distinct $compute $asArray` | P:distinct, P:compute, P:compute-empty, P:as-array | Verified | Single values use `$compute=$all`, because iOS cannot parse bare JSON numbers |
| Relations | deferred, `$expand` | P:relation-one, P:relation-many, P:expand | Verified | |
| Create, update, delete | `$method=update`, `$method=delete` | P:create-update-delete, P:validation | Verified | A new record can start with a stamp above 1, because 4D reuses the slots of deleted records |
| Optimistic locking | `__STAMP` | P:stale-stamp | Verified | 4D overwrites silently when `__STAMP` is missing, so the SDK always sends it unless told to force |
| Batch, atomic | `$atomic=true` | P:batch-atomic | Verified | 4D returns only the last row of a batch |
| Entity sets | `$method=entityset`, `$entityset/{id}`, `$logicOperator` | P:entity-set, P:entity-set-combine | Verified | Any session that knows an ID can read the set, including rows outside its own scope. Never log or share IDs |
| Release of entity sets | `POST /rest/$entityset/$release`, body `[id, …]` | P:entity-set-release | Verified | **The documentation shows a dataclass name in this path. With it, 4D answers 404/1802 and keeps the set** (P:entity-set-release-documented-path) |
| Functions | `$catalog/{fn}`, `{class}/{fn}`, `{class}(key)/{fn}`, on selections and sets | P:function-datastore, P:function-dataclass, P:function-entity, P:function-selection, P:function-error | Verified | Thrown errors arrive as HTTP 500 |
| Functions over GET | `?$params=` | P:function-get | Verified | Only functions declared `onHTTPGet`; others answer 403/1829 |
| Singletons | `$singleton/{class}/{fn}` | P:singleton | Verified | |
| Upload, pictures, blobs | `$upload`, `$imageformat`, `$binary` | P:media, P:media-unknown-upload | Verified | Clearing a picture works by saving `null` |

## Sessions

| Feature | Test | State | Limits |
|---|---|---|---|
| Force login | B | Verified | Needs a `DataStore.authentify()` function and `"forceLogin": true` in `roles.json` |
| Silent renewal, once for parallel requests | B | Verified | Credentials are kept in memory only, so there is no renewal after a restart |
| User switch in one session | B | Verified | See the warning about `setPrivileges()` in the [companion contract](companion-contract.md#login) |
| Missing privileges | B | Verified | 401/155x for data, 500/1656 for functions; both become `FourDAuthError` with reason `forbidden` |
| Logout | B | Verified | Needs a server function. `$directory/logout` is not implemented by 21.2 (HTTP 500) |
| Session limit | `core.test.ts` | Implemented, unverified | 402/1823 with malformed JSON was observed by hand; the automatic test uses a mock. Logging out does not free the licence seat |
| Legacy directory login | B (refusal only) | Provisional | `$directory/login` answers `true` even for wrong passwords in force-login mode, so the SDK checks `$info` afterwards. A successful legacy login was not tested: it needs a project without force login |
| Guest, e-mail and code login | B | Server extension required; verified with the companion | |

## Platforms

| Feature | Platform | Test | State | Limits |
|---|---|---|---|---|
| Browser through a same-origin proxy | Chromium | manual run of the examples | Verified | See [CORS](#cors) |
| Browser from a foreign origin | Chromium | manual | Unsupported | See [CORS](#cors) |
| Native HTTP, bytes, errors | iOS simulator 27.2 | N | Verified | No upload progress, no native abort. Redirects are followed by the SDK, same origin only |
| Session after an app restart | iOS simulator 27.2 | N | Verified | The Keychain outlives an uninstalled app |
| Separate sessions per context | iOS simulator 27.2 | N | Verified | |
| SQLite and files after a restart | iOS simulator 27.2 | N | Verified | The SQLCipher option was not tested |
| Physical iPhone or iPad | iOS | none | Implemented, unverified | |
| All of the above | Android | none | Implemented, unverified | No Android SDK on the test machine; see `tests/native-android` |
| Push registration | iOS, Android | `capacitor.test.ts`, B | Server extension required; implemented, unverified on devices | The server part is verified; no push was ever sent |

## Offline

| Feature | Test | State | Limits |
|---|---|---|---|
| Mirror, outbox, temporary keys | C, `offline.test.ts` | Verified | |
| Lost answers with an idempotency attribute | C | Verified | Without the attribute the change waits for a decision |
| Merge and conflicts | C | Verified | |
| Refresh by stamp (stock REST) | C (`Companies`), `offline.test.ts` | Verified | Finds deletions by comparing all keys |
| `__GlobalStamp` as cursor | none | Unsupported by choice | Its order across transactions is not documented |
| `__DeletedRecords` | B | Unsupported by choice | By default it shows a user the keys of deleted records outside their scope. The reference project closes it in `roles.json` |
| Change log with deletions | C | Server extension required; verified with the companion | |

## CORS

On 21.2 every request with a foreign `Origin` header got HTTP 403, whatever we entered in the CORS settings of the project. We did not find the cause. Browser apps must share an origin with 4D: put a reverse proxy in front that removes or rewrites `Origin`, as the examples do with their dev servers. Native apps are not affected, since native HTTP sends no `Origin`.

## Updating this ledger

Run `FOURD_RECORD=1 pnpm test:live` against the new version, look at the fixture diff, then change the rows. A passing mock or unit test never makes a row Verified.
