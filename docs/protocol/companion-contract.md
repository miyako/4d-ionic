# Companion contract, version 1

The companion is optional 4D code (`server/companion`) that adds what stock REST lacks: mobile login, a change log with deletions, device registration and idempotent actions. It uses ordinary class functions, so nothing here is a private protocol.

Every answer of `info()` and `changes()` carries `version`. The SDK refuses any version but 1. A change that breaks this contract raises the number; new optional fields do not.

## Installing it

1. Copy `server/companion/Sources/Classes/*` and `Methods/MobileChange_log.4dm` into your project.
2. Add the tables `MobileUsers`, `MobileDevices`, `MobileChanges`, `MobileActionLog`, `MobileAudit` and `MobileMeta` as defined in `server/reference/Project/Sources/catalog.4DCatalog`. `MobileChanges.ID` must be an auto-incremented Longint, and `MobileActionLog.actionKey` needs a unique index.
3. Write your own `MobileHooks` class. The one in `server/reference` is an example: it holds the policy, the data scope, the actions and the delivery of login codes.
4. Call `MobileChange_log` from the triggers of each table you want to synchronize (see `Triggers/table_2.4dm`). Triggers also see writes that do not come through REST.
5. Copy the `MobileCompanion.*` and `Mobile*` permissions from `roles.json`. The `Mobile*` tables must stay readable by server code only.
6. Expose `authentify` in your `DataStore` class and call `cs.MobileAuth.me.authenticate($credentials)`.

## Login

`POST /rest/$catalog/authentify` with one object in an array. The answer is always

```json
{ "success": true, "statusText": "", "verify": false, "userInfo": { "userId": "3", "login": "…", "displayName": "…", "role": "…", "companyID": 1 } }
```

| `kind` | Other fields | Result |
|---|---|---|
| `password` (default) | `name`, `password` | Session with the user's role |
| `mobile` | `email` | `success: false, verify: true`; a code is delivered by `MobileHooks.deliverCode` |
| `verify` | `email`, `code` | Session with the user's role |
| `guest` | none | Session with the role `guest`, if `MobileHooks.allowsGuest()` permits it |

- Refused logins look the same for unknown users, wrong passwords and locked users. A `mobile` request for an unknown address looks like one for a known address.
- A code is valid for 10 minutes, once, and only in the session that asked for it.
- Five failures lock a user for 60 seconds.
- **`Session.setPrivileges()` adds to the privileges a session already has.** `MobileAuth` therefore calls `Session.clearPrivileges()` first. Do the same in any login function of your own; otherwise a user who logs in after an administrator on the same device keeps the administrator's rights. We measured this on 4D Server 21.2.
- Requests for codes are not rate-limited. Add a limit in `deliverCode` before you connect a mail or SMS gateway.

## Change log

`POST /rest/$singleton/MobileCompanion/changes` with `[since, options]`. Privilege: `read`.

| Option | Meaning |
|---|---|
| `limit` | Entries examined per page, 1 to 1000, default 200 |
| `epoch` | The `epoch` of the previous answer |
| `dataClasses` | Report only these classes |

```json
{ "version": 1, "epoch": "…", "cursor": 10500, "hasMore": false, "reset": false, "covered": ["Employees"],
  "changes": [{ "dataClass": "Employees", "key": "43", "operation": "delete", "stamp": 10500 }] }
```

- **Order.** `stamp` rises strictly. `operation` is `create`, `update` or `delete`. Entries carry keys only; clients read the values through normal REST with normal permissions.
- **Start.** `since: null` returns the current cursor and no changes. Take it before a full download, then ask for everything after it.
- **Paging.** Repeat with the returned `cursor` while `hasMore` is true. A page can be empty and still have a successor, because invisible entries are skipped after counting.
- **Repeats.** The same cursor returns the same entries again until they are purged. Applying an entry twice does no harm.
- **Reset.** `reset: true` means the cursor is older than the retained log, ahead of it, or from another data file (`epoch`). Download everything again.
- **Coverage.** `covered` lists the requested classes that are logged and visible to this user. A client must not wait for changes of any other class.
- **Delay.** Sequence numbers are assigned before a transaction commits. If one is missing among the entries of the last 10 seconds, the log stops before it, because the missing entry may still be committed. A rolled-back write therefore delays newer changes by up to 10 seconds. It never loses them.
- **Limit.** A transaction that stays open longer than 10 seconds after its write can be missed by a client that synchronizes meanwhile. Keep write transactions short, or raise the limit in `_stableHead`.
- **Scope.** A row that moves out of a user's scope appears as `delete` in the old scope and `create` in the new one. Keys outside the scope are never sent.
- **Retention.** `purgeChanges(keep)` keeps the last `keep` entries. Privilege: `refAdmin`. Run it regularly on the server.

## Devices

| Function | Privilege | Notes |
|---|---|---|
| `registerDevice({deviceId, pushToken, platform, appId?})` | `execute` | `deviceId` has 8 to 80 characters. A device that belongs to another user is refused. A push token is detached from any earlier device ID. |
| `unregisterDevice(deviceId)` | `execute` | Only the owner's own device |

Both return `{success, statusText}`. Sending pushes (APNs, FCM) is up to your server and is not included.

## Actions

| Function | Privilege | Notes |
|---|---|---|
| `actions()` | `execute` | Definitions from `MobileHooks.actionDefinitions()` |
| `runAction(actionId, name, params)` | `write` | `{success, statusText, result, replayed}` |

`actionId` has 8 to 120 characters and is chosen by the client. The same user repeating an ID gets the recorded outcome with `replayed: true`, and nothing runs again. The record and the action's writes share one transaction. Failed runs are not recorded, so they can be repeated.

## Other

`info()` (privilege `connect`) returns `{version, epoch, cursor, config}`. Logins, device changes and actions are written to `MobileAudit`.

## Tests

`tests/integration/b-session.test.ts` covers each function above against a real server, including access without a login and by the wrong user.
