#!/usr/bin/env node
// Controls the 4D reference server: start [--keep] | stop [--now] | status | sync-companion [--check]
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const ref = join(root, 'server/reference');
const data = join(ref, 'Data');
const pidFile = join(data, 'server.pid');
const boot = join(data, 'boot.json');
const binary = process.env.FOURD_SERVER_BIN ?? '/Applications/4D 21.2/4D Server.app/Contents/MacOS/4D Server';
const { httpPort } = JSON.parse(readFileSync(join(ref, 'Resources/server.json'), 'utf8'));
const url = `http://127.0.0.1:${httpPort}/rest/$catalog`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pid = () => (existsSync(pidFile) ? Number(readFileSync(pidFile, 'utf8')) : 0);
const alive = (p) => { try { return p > 0 && (process.kill(p, 0), true); } catch { return false; } };
const reachable = () => fetch(url, { signal: AbortSignal.timeout(1000) }).then((r) => r.status < 500, () => false);

function syncCompanion(check) {
  const pairs = ['Classes', 'Methods'].flatMap((d) => readdirSync(join(root, 'server/companion/Sources', d))
    .map((f) => [join(root, 'server/companion/Sources', d, f), join(ref, 'Project/Sources', d, f)]));
  const stale = pairs.filter(([a, b]) => !existsSync(b) || readFileSync(a, 'utf8') !== readFileSync(b, 'utf8'));
  if (check && stale.length) { console.error(`companion copy is stale: ${stale.map((p) => p[1]).join(', ')}`); process.exit(1); }
  for (const [a, b] of stale) cpSync(a, b);
  console.log(`companion in sync (${pairs.length} files, ${check ? 0 : stale.length} copied)`);
}

// A headless 4D Server usually ignores SIGTERM. `now` skips the wait and is meant for data that is thrown away.
async function stop(now) {
  const p = pid();
  if (alive(p)) {
    if (!now) {
      process.kill(p, 'SIGTERM');
      for (let i = 0; i < 100 && alive(p); i++) await sleep(100);
    }
    if (alive(p)) process.kill(p, 'SIGKILL');
    for (let i = 0; i < 50 && alive(p); i++) await sleep(50);
  }
  rmSync(pidFile, { force: true });
  console.log('stopped');
}

async function start(keep) {
  if (alive(pid())) await stop(!keep);
  if (await reachable()) throw new Error(`port ${httpPort} is already served by another process`);
  syncCompanion(false);
  // Every fresh start gets a new, reseeded data folder; the previous one is kept once as Data.previous.
  if (!keep && existsSync(data)) {
    rmSync(`${data}.previous`, { recursive: true, force: true });
    renameSync(data, `${data}.previous`);
  }
  mkdirSync(data, { recursive: true });
  rmSync(boot, { force: true });
  const log = openSync(join(data, 'server.log'), 'a');
  const child = spawn(binary, ['--project', join(ref, 'Project/FourDIonicReference.4DProject'), '--data', join(data, 'reference.4DD'), '--create-data', '--headless'],
    { detached: true, stdio: ['ignore', log, log] });
  child.unref();
  writeFileSync(pidFile, String(child.pid));
  for (let i = 0; i < 300; i++) {
    if (existsSync(boot)) {
      if (!/"ok":\s*true/.test(readFileSync(boot, 'utf8'))) break;
      if (await reachable()) { console.log(readFileSync(boot, 'utf8')); return; }
    }
    if (!alive(child.pid)) break;
    await sleep(200);
  }
  console.error(existsSync(boot) ? readFileSync(boot, 'utf8') : readFileSync(join(data, 'server.log'), 'utf8').slice(-4000));
  throw new Error('4D Server did not become ready');
}

const [command, flag] = process.argv.slice(2);
if (command === 'start') await start(flag === '--keep');
else if (command === 'stop') await stop(flag === '--now');
else if (command === 'status') console.log(JSON.stringify({ pid: pid(), alive: alive(pid()), reachable: await reachable(), url }));
else if (command === 'sync-companion') syncCompanion(flag === '--check');
else { console.error('usage: reference-server.mjs start [--keep] | stop [--now] | status | sync-companion [--check]'); process.exit(2); }
