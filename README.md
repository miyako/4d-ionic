# 4D for Ionic and Capacitor

TypeScript packages for apps that talk to 4D Server over REST and ORDA, online and offline.

| Package | Purpose |
|---|---|
| `@miyako/four-d` | Client: sessions, queries, entities, functions, files. No framework, no dependencies |
| `@miyako/four-d-offline` | Local mirror, outbox, synchronization, conflicts |
| `@miyako/four-d-capacitor` | Native HTTP, Keychain/Keystore, SQLite, app lifecycle, push registration |
| `@miyako/four-d-angular`, `-react`, `-vue` | Bindings for signals, hooks and composables |
| `@miyako/four-d-ionic` | All of the above except the bindings, plus models for login, sync and forms |
| `@miyako/four-d-codegen` | `four-d` command: TypeScript types from the catalog |

Version 0.1.0 is not published to npm. It was tested with **4D Server 21.2** in Node, in Chromium behind a same-origin proxy and in the iOS simulator. **Android was not tested.** [What works, and the evidence for it](docs/protocol/compatibility.md)

## Use

```ts
import { createFourD, forceLogin } from '@miyako/four-d';

const db = createFourD({ baseUrl: 'https://server.example.com', auth: forceLogin({ logoutFunction: 'logout' }) });
await db.auth.login({ name, password });

const page = await db.dataclass<Employee>('Employees').where('salary > :1', [4000]).orderBy('lastName').top(20).fetch();
const employee = page.at(0)!;
await employee.set('salary', 5000).save();           // fails with FourDConflictError if someone else saved first
await db.call('getDashboardStatistics', [2026]);
```

`forceLogin` calls your `DataStore.authentify()` function. [Example](server/reference/Project/Sources/Classes/DataStore.4dm)

On a device, `FourDCapacitor` supplies transport, storage and connectivity:

```ts
import { FourDCapacitor } from '@miyako/four-d-capacitor/auto';

const platform = await FourDCapacitor.create({ databaseName: 'field' });
const db = createFourD({ baseUrl, transport: platform.transport, cookieStore: platform.cookies, session: platform.session, auth });
await db.connect();                                   // restores the last session
```

Generate types from a running server:

```bash
four-d generate --url https://server.example.com --login --out src/4d
```

## Documentation

[Offline](docs/offline/README.md) · [Security](docs/security/README.md) · [Architecture](docs/architecture/README.md) · [API](docs/api/README.md) · [Companion contract](docs/protocol/companion-contract.md) · [Compatibility](docs/compatibility.md) · [Examples](examples/README.md) · [Server](server/README.md) · [Changes](CHANGELOG.md)

## Develop

Needs Node 22.13 or later and pnpm 9. The live tests also need a licensed 4D Server 21.2.

| Command | Does |
|---|---|
| `pnpm install && pnpm build` | Builds all packages |
| `pnpm test` | Unit tests and replay of the recorded exchanges |
| `pnpm test:live` | Starts the reference server with fresh data and tests against it |
| `FOURD_RECORD=1 pnpm test:live` | Also records the exchanges again |
| `pnpm test:ios --device "iPhone 17"` | Native suite in a booted simulator; run `pnpm server:start` first |
| `pnpm lint`, `pnpm typecheck` | Static checks, including package boundaries |
| `pnpm build:examples`, `pnpm docs:api` | Example apps, API reference |
