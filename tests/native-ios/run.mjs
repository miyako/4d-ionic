#!/usr/bin/env node
// Runs examples/vanilla-capacitor/src/native-tests.ts in an iOS simulator against the reference server,
// kills the app, starts it again and runs the second half.
// Usage: node tests/native-ios/run.mjs [--device <name or UDID>] [--skip-build]
import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { device: { type: 'string', default: 'booted' }, 'skip-build': { type: 'boolean' } } });
const app = fileURLToPath(new URL('../../examples/vanilla-capacitor/', import.meta.url));
const xcode = '/Applications/Xcode.app/Contents/Developer';
const env = { ...process.env, NATIVE_TEST: '1', ...(!process.env.DEVELOPER_DIR && existsSync(xcode) ? { DEVELOPER_DIR: xcode } : {}) };
const run = (command, args) => {
  const from = Date.now();
  const output = execFileSync(command, args, { cwd: app, env, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'inherit'] });
  console.log(`     ${command} ${args[0] === 'simctl' ? args[1] : args[0]}: ${((Date.now() - from) / 1000).toFixed(1)} s`);
  return output;
};
const id = 'com.example.fourd.vanilla';
const product = `${app}ios/DerivedData/Build/Products/Debug-iphonesimulator/App.app`;

if (!values['skip-build']) {
  run('npm', ['run', '-s', 'build:native-test']);
  run('npx', ['cap', 'sync', 'ios']);
  // Ad-hoc signing: without any signature the simulator refuses access to the Keychain.
  run('xcodebuild', ['-project', 'ios/App/App.xcodeproj', '-scheme', 'App', '-configuration', 'Debug', '-sdk', 'iphonesimulator', '-destination', 'generic/platform=iOS Simulator',
    '-derivedDataPath', 'ios/DerivedData', 'CODE_SIGN_IDENTITY=-', 'ONLY_ACTIVE_ARCH=YES', `ARCHS=${process.arch === 'arm64' ? 'arm64' : 'x86_64'}`, '-quiet', 'build']);
}

const simctl = (...args) => run('xcrun', ['simctl', ...args]);
function phase() {
  return new Promise((resolve, reject) => {
    const results = [];
    const child = spawn('xcrun', ['simctl', 'launch', '--console-pty', '--terminate-running-process', values.device, id], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    const timer = setTimeout(() => { child.kill(); reject(new Error(`no result after 4 minutes; last lines:\n${text.slice(-3000)}`)); }, 240_000);
    let text = '', seen = 0;
    const read = (chunk) => {
      text += chunk;
      const lines = text.split('\n');
      for (; seen < lines.length - 1; seen++) {
        const at = lines[seen].indexOf('NATIVE-TEST ');
        if (at < 0) continue;
        const line = JSON.parse(lines[seen].slice(at + 12).trim());
        if (line.done) { clearTimeout(timer); child.kill(); resolve(results); return; }
        results.push(line);
        console.log(`${line.ok ? 'ok  ' : 'FAIL'} [${line.phase}] ${line.name}${line.ok ? ` (${line.ms} ms)` : `: ${line.error} ${JSON.stringify(line.kind ?? '')}`}`);
      }
    };
    child.stdout.on('data', read); child.stderr.on('data', read);
    child.on('error', reject);
  });
}

/** Closing the console usually ends the app already. */
function quit() { try { execFileSync('xcrun', ['simctl', 'terminate', values.device, id], { env, stdio: 'ignore' }); } catch { /* not running */ } }

try { simctl('uninstall', values.device, id); } catch { /* not installed */ }
simctl('install', values.device, product);
const results = await phase();
quit();
results.push(...await phase());
quit();
const failed = results.filter((r) => !r.ok).length;
console.log(`${results.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
