import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** Every live run starts from freshly seeded data. Set FOURD_TEST_URL to use a server you manage yourself. */
export default function setup(): (() => void) | undefined {
  if (process.env['FOURD_TEST_URL']) return undefined;
  const script = fileURLToPath(new URL('../../scripts/reference-server.mjs', import.meta.url));
  const run = (...command: string[]) => execFileSync(process.execPath, [script, ...command], { stdio: ['ignore', 'ignore', 'inherit'] });
  run('start');
  return () => { if (!process.env['FOURD_KEEP_SERVER']) run('stop', '--now'); };
}
