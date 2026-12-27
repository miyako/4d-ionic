# @miyako/four-d-capacitor

Capacitor adapters. `@miyako/four-d-capacitor/auto` wires up the recommended plugins, which must all be installed:

```bash
npm install @capacitor/network @capacitor/filesystem @capacitor-community/sqlite @aparajita/capacitor-secure-storage
```

To use other plugins, import `FourDCapacitor` from the main entry and pass your own. Only iOS was tested, in the simulator. See [Security](../../docs/security/README.md).
