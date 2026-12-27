import { mkdirSync, writeFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { scenarios } from '../protocol/scenarios';
import { recorder } from '../support/exchange';
import { credentials, liveClient } from '../support/live';

const directory = new URL('../fixtures/protocol/21.2/', import.meta.url);
const record = recorder();
const db = liveClient('main', { transport: record.transport });

describe('protocol scenarios on a real 4D Server', () => {
  beforeAll(async () => {
    await db.auth.login(credentials('admin'));
    const catalog = await db.catalog();
    const { __UNIQID: _id, ...raw } = catalog.raw;
    if (process.env['FOURD_RECORD']) { mkdirSync(directory, { recursive: true }); writeFileSync(new URL('../fixtures/catalog-21.2.json', import.meta.url), `${JSON.stringify(raw, null, 1)}\n`); }
  });
  afterAll(async () => { await db.auth.logout(); });

  it.each(scenarios.map((s) => [s.id, s] as const))('%s', async (id, scenario) => {
    record.take();
    await scenario.run(db);
    const exchanges = record.take();
    expect(exchanges.length).toBeGreaterThan(0);
    expect(db.internals.entitySets.size).toBe(0);
    if (process.env['FOURD_RECORD']) writeFileSync(new URL(`${id}.json`, directory), `${JSON.stringify({ id, feature: scenario.feature, server: '4D Server 21.2 (100711)', exchanges }, null, 1)}\n`);
  });
});
