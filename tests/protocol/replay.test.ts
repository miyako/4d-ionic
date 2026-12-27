import { existsSync, readFileSync } from 'node:fs';
import { createFourD } from '@miyako/four-d';
import { describe, expect, it } from 'vitest';
import { replayer, type Exchange } from '../support/exchange';
import { recordedCatalog } from '../support/mock-server';
import { scenarios } from './scenarios';

/** Proves that the SDK still sends the requests that 4D Server accepted when the fixtures were recorded. */
describe('recorded on 4D Server 21.2', () => {
  it.each(scenarios.map((s) => [s.id, s] as const))('%s', async (id, scenario) => {
    const file = new URL(`../fixtures/protocol/21.2/${id}.json`, import.meta.url);
    expect(existsSync(file), 'record it with "pnpm test:live"').toBe(true);
    const { exchanges } = JSON.parse(readFileSync(file, 'utf8')) as { exchanges: Exchange[] };
    const replay = replayer(exchanges);
    const db = createFourD({ baseUrl: 'https://fixtures.example', transport: replay.transport });
    db.lifecycle.seedCatalog(recordedCatalog());
    await scenario.run(db);
    expect(replay.left()).toBe(0);
  });
});
