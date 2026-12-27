# Architecture

```text
app ── four-d-angular / four-d-react / four-d-vue     thin bindings, no protocol code
  │    four-d-ionic                                   headless models: login, sync, forms, pictures
  ├── four-d-offline                                  local mirror, outbox, conflicts
  ├── four-d-capacitor                                native HTTP, Keychain, SQLite, lifecycle, push
  └── four-d                                          REST/ORDA client, sessions, catalog, errors
                      four-d-codegen (command line)   TypeScript types from the catalog
```

`four-d` depends on nothing, not even on Capacitor or a framework. Platform services reach it through small interfaces (`HttpTransport`, `CookieStore`, `SecretStore`, `Connectivity`). `scripts/check-boundaries.mjs` fails the build when a package imports something it must not.

## State

```text
unconfigured ─ probing ─ guest ─ authenticating ─ ready ⇄ syncing
                                       ├ pendingVerify   ├ offlineReady
                                       └ denied          └ expired
```

`client.state` is the only source for guards and indicators. `offlineReady` means: there is local data for a known user, but no server.

## Decisions worth knowing

- **One renewal for many requests.** When a session expires, parallel requests wait for a single new login. A counter keeps late answers of the old session from replacing the new cookie.
- **Repeating requests.** A request is repeated only when 4D refused it for lack of a session, which proves that it did not run. After a network failure nothing is repeated: the error says with `ambiguous` whether the request may have run, and the caller or the outbox decides.
- **Entity sets are owned.** `withEntitySet`, `pages()` and cancellation always release them. Release uses `POST /rest/$entityset/$release` without a dataclass name.
- **Stamps always travel.** 4D overwrites silently when an update has no stamp.
- **No local filter language.** Offline queries take a JavaScript predicate. A partial copy of ORDA's query syntax would give different answers online and offline.
- **Local writes are one transaction.** The visible record and its outbox entry are stored together or not at all.

See also [offline](../offline/README.md), [security](../security/README.md) and the [ledger](../protocol/compatibility.md).
