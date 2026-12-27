# Security

## What the SDK does

| Topic | Behaviour |
|---|---|
| Transport | Refuses `http://` unless `security.allowInsecureLocalhost` is set and the host is this computer. There is no option to skip certificate checks |
| Redirects | Followed to the same origin only, so a redirect cannot take the session elsewhere. In a browser, the browser's own rules apply |
| Passwords | Kept in memory for silent renewal, never stored or logged. The code generator does not accept one as an argument |
| Session cookie | In the Keychain or Keystore on devices, out of iCloud and device backups. In browsers it stays an HttpOnly cookie that JavaScript cannot read. Never in `localStorage` |
| Native cookie jar | Emptied before and after use, so sessions of two contexts do not mix |
| User switch | The previous session is ended first. A cookie is reused only after the server confirmed that it dropped all privileges |
| Errors | `FourDError.toJSON()` leaves out request bodies, cookies and passwords |
| Ambiguous writes | Never repeated automatically |
| Connect links | Only known fields, HTTPS and allowed hosts are accepted. The app must ask before using a new server |
| Local data | Separate per server, context and user. Wiped at logout by default (`onLogout`) |

## What the server must do

- Enforce every rule in 4D: roles and privileges, `restrict` events, `validateSave`. Filters and offline scopes in the app are conveniences.
- Call `Session.clearPrivileges()` before `Session.setPrivileges()` in the login function. `setPrivileges()` only adds.
- Close `__DeletedRecords` in `roles.json`, as the reference project does. By default every user who may read can list the keys of deleted records, including those of other companies. We confirmed this on 21.2. Close the companion's tables too.
- Compare names and e-mail addresses with `===`. With `=`, a login of `@` matches any user.
- Treat entity set IDs as secrets: any session can read a set whose ID it knows.

## What the app must decide

- **Encryption.** The local database is not encrypted by default. iOS encrypts files until the first unlock after a restart. For more, pass `encrypted: true` and enable SQLCipher in the SQLite plugin's configuration. We did not test this option. Cached media files are never encrypted by the SDK.
- **Debug logs.** In debug builds Capacitor prints everything that crosses the native bridge, including cookies and records. Set `loggingBehavior: 'none'` in `capacitor.config.ts`, as the examples do.
- **Backups.** Set `android:allowBackup="false"`, as the example does.
- **Reinstall.** iOS keeps Keychain items when an app is deleted. To force a new login after a reinstall, clear the session on the first start.
- **Retention.** `onLogout: 'keep'` leaves records on the device for the next login of the same user. `offline.wipe()` removes them at any time.

## Review status

These points were checked by reading the code and by the tests in `tests/unit`, `tests/integration` and the native suite. There was no independent security review, and Android was not tested.

## Reporting a problem

Please report vulnerabilities privately to the maintainer, not in a public issue.
