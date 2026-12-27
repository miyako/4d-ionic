# Changes

Each package follows semantic versioning. This file covers the set that was tested together.

## 0.1.0 (not released)

All packages start at 0.1.0. Companion contract 1, offline storage format 1.

Tested: 4D Server 21.2, Node 26, Chromium, iOS simulator 27.2. Not tested: Android, physical devices, any other 4D version.

Known limits: browser apps need the same origin as 4D; without the companion, each sync reads all keys in the scope; upload progress on devices jumps from 0 to 100 %.

When a release changes the offline storage format or the companion contract, its notes say so here, together with the migration.
