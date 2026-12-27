# API reference

`pnpm docs:api` generates the full reference into `docs/api/reference`. Start with:

| To | Use |
|---|---|
| connect | `createFourD(config)`, `client.connect()`, `client.state`, `client.on('state', …)` |
| log in | `client.auth.login()`, `.verify()`, `.logout()` with `forceLogin`, `mobileAuth`, `guestAuth`, `legacyDirectoryLogin`, `customAuth` |
| read | `client.dataclass('X').get(key)`, `.where(filter, params).orderBy().top().fetch()`, `.pages()`, `.count()`, `.statistics()` |
| write | `.create(values)`, `entity.set().save()`, `entity.delete()`, `.save([…], { atomic })` |
| call functions | `client.call()`, `dataclass.call()`, `entity.call()`, `query.call()`, `client.singleton('X').call()` |
| handle files | `client.media.uploadPicture()`, `entity.media('photo').load()` |
| use several servers | `new FourDContexts()` |

All errors extend `FourDError`:

| Class | `kind` | Typical `reason` |
|---|---|---|
| `FourDAuthError` | `auth` | `denied`, `notLoggedIn`, `forbidden` |
| `FourDSessionLimitError` | `sessionLimit` | |
| `FourDNetworkError` | `network` | `gateway`; `ambiguous` tells whether the request may have run |
| `FourDOfflineError` | `offline` | `onlineOnly`, `noIdentity` |
| `FourDNotFoundError` | `notFound` | `entity`, `entitySet` |
| `FourDConflictError` | `conflict` | `staleStamp`, `locked` |
| `FourDRejectedError` | `rejected` | `pendingChanges`, or your own error codes in `codes` |
| `FourDCatalogChangedError` | `catalogChanged` | |
| `FourDServerError` | `server` | `serverErrors` holds 4D's own messages |
