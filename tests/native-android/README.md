# Android native tests

**Not run yet.** The machine this was developed on has no Java and no Android SDK, so every Android row in the [ledger](../../docs/protocol/compatibility.md) is unverified.

The suite is the one used for iOS, `examples/vanilla-capacitor/src/native-tests.ts`. To run it on an emulator:

1. `pnpm build && pnpm server:start`
2. `adb reverse tcp:38080 tcp:38080`, so that `localhost` on the device reaches the server.
3. In `examples/vanilla-capacitor`: `pnpm build:native-test`, `NATIVE_TEST=1 npx cap sync android`, `npx cap run android`.
4. Read the results on the screen or with `adb logcat | grep NATIVE-TEST`. Expect 12 results that are `"ok":true`.
5. Force-stop the app (`adb shell am force-stop com.example.fourd.vanilla`) and start it again. Expect 3 more.

Then update the ledger with the Android version and the results. Look closely at joined `Set-Cookie` headers, error bodies of binary requests and the Keystore after a restart: those paths differ from iOS.
