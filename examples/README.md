# Examples

The same small app four times: log in, list employees, edit them offline, synchronize, resolve conflicts.

| Example | Start | Address |
|---|---|---|
| `vanilla-capacitor` | `pnpm --filter example-vanilla-capacitor dev` | http://localhost:5180 |
| `ionic-react` | `pnpm --filter example-ionic-react dev` | http://localhost:5181 |
| `ionic-vue` | `pnpm --filter example-ionic-vue dev` | http://localhost:5182 |
| `ionic-angular` | `pnpm --filter example-ionic-angular dev` | http://localhost:5183 |

Run `pnpm build` and `pnpm server:start` first. Log in with a user from `server/reference/Resources/seed.json`. `FOURD_URL` points the dev proxy at another server.

`src/backend.ts` holds the whole 4D setup and is nearly the same in each example. In a browser, local data lives in memory and is gone after a reload.

After rebuilding the packages, delete `ionic-angular/.angular/cache`: the Angular dev server keeps serving the old build otherwise.

## On a device

`vanilla-capacitor` contains the `ios` and `android` projects. For the others run `npx cap add ios`.

```bash
pnpm --filter example-vanilla-capacitor build
```
```bash
pnpm --filter example-vanilla-capacitor sync
```

Then open `ios/App/App.xcodeproj` in Xcode. The app expects the server at `http://localhost:38080`, which works in the iOS simulator. The Xcode project permits plain HTTP to local addresses only; use HTTPS for anything else. The first Xcode build downloads SQLCipher (50 MB). If it hangs there, stop it and build again.
