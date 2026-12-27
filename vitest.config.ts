import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { BaseSequencer, type TestSpecification } from 'vitest/node';

/** File order by name: the live suites share one server, so their order must not change between runs. */
class ByName extends BaseSequencer {
  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> { return [...files].sort((a, b) => a.moduleId.localeCompare(b.moduleId)); }
}

const src = (path: string) => fileURLToPath(new URL(`./packages/${path}`, import.meta.url));
const alias = [
  { find: /^@miyako\/four-d-offline\/node$/, replacement: src('four-d-offline/src/node.ts') },
  ...['four-d-capacitor', 'four-d-offline', 'four-d-codegen', 'four-d-angular', 'four-d-react', 'four-d-vue', 'four-d-ionic', 'four-d']
    .map((name) => ({ find: new RegExp(`^@miyako/${name}$`), replacement: src(`${name}/src/index.ts`) })),
];

export default defineConfig({
  test: {
    sequence: { sequencer: ByName },
    projects: [
      { resolve: { alias }, test: { name: 'unit', include: ['tests/unit/**/*.test.ts', 'tests/protocol/**/*.test.ts', 'packages/*/test/**/*.test.ts'] } },
      // One worker: 4D sessions occupy licence seats, so live suites run one after another.
      { resolve: { alias }, test: { name: 'live', include: ['tests/integration/**/*.test.ts'], fileParallelism: false, testTimeout: 20_000, hookTimeout: 40_000, globalSetup: ['tests/support/live-setup.ts'] } },
    ],
  },
});
