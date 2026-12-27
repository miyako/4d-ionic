# iOS native tests

```bash
pnpm test:ios --device "iPhone 17"
```

Builds `examples/vanilla-capacitor` with the native suite, installs it in a booted simulator, runs 12 checks, kills the app, starts it again and runs 3 more. It needs Xcode and the reference server (`pnpm server:start`). `--skip-build` reuses the last build.
