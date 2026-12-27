import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { createFourD, FetchTransport, forceLogin } from '@miyako/four-d';
import { generate, type Supplement } from './index';

const HELP = `Usage: four-d generate (--url <server> | --catalog <file>) --out <dir> [options]
       four-d snapshot --url <server> --out <file>

  --url <server>          Server or catalog URL. Quote it with '…': shells expand "$catalog".
  --catalog <file>        Saved catalog, as written by "four-d snapshot".
  --out <path>            Output directory (generate) or file (snapshot).
  --format typescript     The only supported format.
  --supplement <file>     JSON with types that the catalog does not contain.
  --runtime-schema        Also emit attribute metadata.
  --check                 Write nothing; fail when the files are not up to date.
  --login                 Log in first. Credentials come from FOURD_USER and FOURD_PASSWORD, or a prompt.
  --allow-http-localhost  Permit http:// for a server on this computer.

A password is never accepted as an argument, because it would end up in the shell history.`;

/** Accepts a server root, a REST root or a full catalog URL. */
export function serverOf(input: string): { baseUrl: string; restPath: string } {
  const url = new URL(input);
  const path = decodeURIComponent(url.pathname).replace(/\/\$catalog(\/.*)?$/, '').replace(/\/+$/, '');
  const at = path.lastIndexOf('/rest');
  return at >= 0 && at + 5 === path.length ? { baseUrl: url.origin + path.slice(0, at), restPath: '/rest' } : { baseUrl: url.origin + path, restPath: '/rest' };
}

function ask(question: string, hidden: boolean): Promise<string> {
  if (!process.stdin.isTTY) throw new Error('No terminal for a prompt: set FOURD_USER and FOURD_PASSWORD');
  const terminal = createInterface({ input: process.stdin, output: process.stderr });
  return new Promise((resolve) => {
    terminal.question(question, (answer) => { terminal.close(); if (hidden) process.stderr.write('\n'); resolve(answer); });
    if (hidden) (terminal as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = () => undefined;
  });
}

async function fetchCatalog(url: string, login: boolean, allowHttp: boolean): Promise<Record<string, unknown>> {
  const db = createFourD({ ...serverOf(url), transport: new FetchTransport({ cookieMode: 'manual' }), auth: forceLogin(), security: { allowInsecureLocalhost: allowHttp } });
  if (login) {
    const name = process.env['FOURD_USER'] ?? await ask('User: ', false);
    const password = process.env['FOURD_PASSWORD'] ?? await ask('Password: ', true);
    await db.auth.login({ name, password });
  }
  return (await db.catalog()).raw as Record<string, unknown>;
}

export async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv, allowPositionals: true,
    options: {
      url: { type: 'string' }, catalog: { type: 'string' }, out: { type: 'string' }, format: { type: 'string' }, supplement: { type: 'string' },
      'runtime-schema': { type: 'boolean' }, check: { type: 'boolean' }, login: { type: 'boolean' }, 'allow-http-localhost': { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    },
  });
  const [command] = positionals;
  if (values.help || !command) { console.log(HELP); return values.help ? 0 : 1; }
  if (command !== 'generate' && command !== 'snapshot') throw new Error(`Unknown command "${command}"`);
  if (values.format && values.format !== 'typescript') throw new Error(`Unsupported format "${values.format}"`);
  if (!values.out) throw new Error('--out is required');
  if (!values.url === !values.catalog) throw new Error('Pass either --url or --catalog');
  const raw = values.catalog ? JSON.parse(await readFile(values.catalog, 'utf8')) as Record<string, unknown>
    : await fetchCatalog(values.url!, values.login === true, values['allow-http-localhost'] === true);

  if (command === 'snapshot') {
    // Identifiers that change per start would make every snapshot differ.
    const { __UNIQID: _id, ...stable } = raw;
    await writeFile(values.out, `${JSON.stringify(stable, null, 2)}\n`);
    return 0;
  }
  const supplement = values.supplement ? JSON.parse(await readFile(values.supplement, 'utf8')) as Supplement : undefined;
  const files = generate(raw, { supplement, runtimeSchema: values['runtime-schema'] });
  if (values.check) {
    const stale: string[] = [];
    for (const f of files) if (await readFile(join(values.out, f.path), 'utf8').catch(() => undefined) !== f.content) stale.push(f.path);
    if (stale.length) { console.error(`Out of date: ${stale.join(', ')}. Run "four-d generate".`); return 1; }
    console.log('Generated code is up to date.');
    return 0;
  }
  await mkdir(values.out, { recursive: true });
  for (const f of files) await writeFile(join(values.out, f.path), f.content);
  console.log(`Wrote ${files.length} files to ${values.out}`);
  return 0;
}
