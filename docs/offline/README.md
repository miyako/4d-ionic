# Working offline

```ts
const offline = createOfflineClient({
  client, store: platform.sqlite, blobs: platform.blobs, connectivity: platform.connectivity,
  scopes: {
    Employees: { mode: 'mirror', filter: 'companyID = :1', params: (user) => [user?.companyID], idempotencyAttribute: 'clientRef' },
    Companies: { mode: 'snapshot' },
    Documents: { mode: 'cache', ttlMs: 60_000 },
  },
});
const employees = offline.dataclass<Employee>('Employees');
await employees.update('42', { salary: 5000 });                       // stored now, sent when possible
const { entities } = await employees.query({ where: (e) => e.salary > 4000, orderBy: 'lastName' });
```

| Mode | Read offline | Write offline | Download |
|---|---|---|---|
| `none` | no | no | never |
| `cache` | what was read before | no | on use, for `ttlMs` |
| `snapshot` | the whole scope | no | at every sync |
| `mirror` | the whole scope | yes | at every sync |

With `autoSync` (the default) the client synchronizes after login, after a restored session and when the network returns, and sends local changes about 300 ms after they are made. `bindAppLifecycle` adds a sync when the app comes to the foreground.

## Refresh strategies

| `strategy` | Needs | Cost per sync | Finds deletions by |
|---|---|---|---|
| `full` | nothing | every row | comparing keys |
| `stamp` | nothing | key and stamp of every row, then the changed rows | comparing keys |
| `changes` | [companion](../protocol/companion-contract.md) | the changed rows | the change log |
| `auto` (default) | | `changes` if the companion covers the class, else `stamp` | |

**Without the companion, 4D has no reliable list of deletions and changes.** `stamp` stays correct but reads all keys in the scope every time, so keep scopes small. Changes to related or computed values do not alter a record's stamp; `stamp` and `changes` miss them until the record itself changes.

## Outbox

Changes are sent in the order they were made. Several edits of one record become one request. A new record gets a key `tmp:…`, which the server's key replaces everywhere once it is known; the old key keeps working in open screens.

| State | Meaning | What happens |
|---|---|---|
| `pending` | not sent yet | sent at the next sync |
| `sending` | app stopped while sending | checked like `unknown` |
| `unknown` | sent, but no answer came | compared with the server; see below |
| `conflict` | someone else changed the same attribute | waits for `resolve()` |
| `failed` | refused, e.g. by `validateSave` | editing the record again retries it |

A blocked change holds back only later changes of the same record and of records that refer to it.

**Lost answers.** An update or delete is recognised by reading the record. A create is recognised only by an `idempotencyAttribute`: a text attribute, unique in 4D, that the client fills. Without it the change stays `unknown`, and the user decides between `resolve(id, 'retry')`, which may create a duplicate, and `resolve(id, 'discard')`. Actions are safe to repeat only through the companion.

## Conflicts

Edits of different attributes are merged. For the same attribute, `conflict` decides: `manual` (default), `client-wins`, `server-wins`, or a function that returns merged values. `offline.conflicts()` holds the base, local and server values. Settle one with `resolve(id, 'local' | 'server' | { values })`. A delete never removes a record that someone changed meanwhile.

## Structure changes

When a synchronized class changes in 4D, sync stops with `FourDCatalogChangedError`, and unsent changes are kept. Call `acceptCatalog()` after checking, or set `onCatalogChange: 'resync'`.

## Users

Local data belongs to one server, context and user. `logout()` refuses while changes are unsent; pass `{ discardPending: true }` after asking the user. `exportPending()` rescues them as JSON.

## Limits

- Local storage keeps one row per record and filters in JavaScript. We tested with hundreds of rows, not with tens of thousands.
- Browsers use memory stores, so a reload loses unsent changes. Offline work is meant for iOS and Android.
- The stored format has version 1. A release that changes it will migrate existing data and say so in its notes.
