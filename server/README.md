# Server side

| Folder | Content |
|---|---|
| `companion/` | Optional 4D classes for mobile login, change log, devices and actions. [Contract and installation](../docs/protocol/companion-contract.md) |
| `reference/` | Complete 4D project used by the tests and examples |

## Reference project

```bash
pnpm server:start
```

Starts 4D Server headless on `http://127.0.0.1:38080` with newly seeded data in about 5 seconds. The data of the previous run moves to `reference/Data.previous`. `node scripts/reference-server.mjs start --keep` keeps the current data, and `pnpm server:stop` ends it. Set `FOURD_SERVER_BIN` when 4D Server is not in `/Applications/4D 21.2`.

The users and their random passwords are in `reference/Resources/seed.json`. They are test data: **never deploy this project.** Login codes "sent" by e-mail land in `reference/Data/mailbox`.

| User | Role | Sees |
|---|---|---|
| `admin` | everything | all companies |
| `staff` | read, write | Acme |
| `other` | read, write | Globex |
| `viewer` | read | Acme |
| `lockme` | used by the lockout test | Acme |

Edit the companion only in `companion/`. Starting the server copies it into the project, and `pnpm lint` fails when the copies differ.

A licence seat stays in use after logout until the session ends. When 4D answers HTTP 402, restart the server.
