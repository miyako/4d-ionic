# Supported versions

| SDK | Minimum tested 4D | Latest tested 4D | Force login | Legacy login | iOS | Android | Browser |
|---|---|---|---|---|---|---|---|
| 0.1.0 | 21.2 | 21.2 | Verified | Refusal only | Simulator 27.2 | Not tested | Same origin only |

Server requirements: scalable sessions, the REST server enabled, HTTPS in production, `"forceLogin": true` with a `DataStore.authentify()` function.

The [ledger](protocol/compatibility.md) lists each feature with its test and its limits. The version of a 4D Server alone says nothing about support: a version counts only after the live tests ran against it.
