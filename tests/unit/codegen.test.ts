import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generate } from '@miyako/four-d-codegen';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { main, serverOf } from '../../packages/four-d-codegen/src/cli';
import { recordedCatalog } from '../support/mock-server';

const root = fileURLToPath(new URL('../../', import.meta.url));
function compile(files: { path: string; content: string }[], usage: string, resolution: 'bundler' | 'node' = 'bundler'): string[] {
  const dir = mkdtempSync(join(root, 'tests/.generated-'));
  try {
    for (const f of [...files, { path: 'usage.ts', content: usage }]) writeFileSync(join(dir, f.path), f.content);
    const program = ts.createProgram([join(dir, 'usage.ts')], {
      strict: true, noEmit: true, target: ts.ScriptTarget.ES2022, module: resolution === 'node' ? ts.ModuleKind.NodeNext : ts.ModuleKind.ESNext, moduleResolution: resolution === 'node' ? ts.ModuleResolutionKind.NodeNext : ts.ModuleResolutionKind.Bundler, types: [], lib: ['lib.es2023.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'], skipLibCheck: true,
      paths: { '@miyako/four-d': [join(root, 'packages/four-d/src/index.ts')] },
    });
    return ts.getPreEmitDiagnostics(program).filter((d) => d.file?.fileName.includes('.generated-')).map((d) => ts.flattenDiagnosticMessageText(d.messageText, ' '));
  } finally { rmSync(dir, { recursive: true }); }
}

describe('codegen', () => {
  it('is deterministic and independent of catalog order', () => {
    const shuffled = recordedCatalog() as any;
    shuffled.dataClasses.reverse();
    shuffled.__UNIQID = 'other';
    expect(generate(shuffled)).toEqual(generate(recordedCatalog()));
  });
  it('emits code that compiles and catches wrong names', { timeout: 30_000 }, () => {
    const files = generate(recordedCatalog(), { runtimeSchema: true, supplement: { dataClasses: { Employees: { functions: { getByCompany: { parameters: [{ name: 'companyID', type: 'number' }] } } } } } });
    const usage = (body: string) => `import { createFourD } from '@miyako/four-d';\nimport { createApi, type Employees } from './index';\nconst db = createApi(createFourD({ baseUrl: 'https://x.example' }));\nexport async function f() {\n${body}\n}\nexport type { Employees };`;
    expect(compile(files, usage(`const e = await db.dataClasses.Employees.get(1);\nconst n: string | null | undefined = e.get('lastName');\nawait db.dataClasses['商品'].query().fetch();\nreturn n;`))).toEqual([]);
    expect(compile(files, usage(`const e = await db.dataClasses.Employees.get(1); return e.get('nope');`)).length).toBeGreaterThan(0);
  });
  it('also compiles in a Node ESM project', { timeout: 30_000 }, () => {
    expect(compile(generate(recordedCatalog(), { runtimeSchema: true }), `export * from './index.js';`, 'node')).toEqual([]);
  });
  it('survives hostile names', { timeout: 30_000 }, () => {
    const names = ['class', 'a-b', 'a_b', '1st', '*/ evil', 'q"uote'];
    const raw = { __NAME: 'x */ y', dataClasses: names.map((name) => ({ name, className: name, collectionName: `${name}Selection`, exposed: true, dataURI: '', attributes: [{ name: 'I D', kind: 'storage', scope: 'public', type: 'long', identifying: true }, { name: 'weird', kind: 'storage', type: 'futureType' }], key: [{ name: 'I D' }] })) };
    expect(compile(generate(raw, { runtimeSchema: true }), `export * from './index';`)).toEqual([]);
  });
  it('rejects a supplement for something that does not exist', () => {
    expect(() => generate(recordedCatalog(), { supplement: { dataClasses: { Nope: {} } } })).toThrow(/Nope/);
  });
  it('checks for drift on the command line', async () => {
    const dir = mkdtempSync(join(root, 'tests/.generated-'));
    try {
      const catalog = join(dir, 'catalog.json'), out = join(dir, 'out');
      mkdirSync(out);
      const raw = recordedCatalog() as any;
      writeFileSync(catalog, JSON.stringify(raw));
      const args = ['generate', '--catalog', catalog, '--out', out];
      expect(await main([...args, '--check'])).toBe(1);
      expect(await main(args)).toBe(0);
      expect(await main([...args, '--check'])).toBe(0);
      raw.dataClasses[0].attributes.push({ name: 'added', kind: 'storage', type: 'string' });
      writeFileSync(catalog, JSON.stringify(raw));
      expect(await main([...args, '--check'])).toBe(1);
      expect(readFileSync(join(out, 'schema.ts'), 'utf8')).toContain('hash');
      await expect(main(['generate', '--out', out])).rejects.toThrow(/--url or --catalog/);
    } finally { rmSync(dir, { recursive: true }); }
  });
  it('understands the usual forms of a server URL', () => {
    for (const url of ['http://localhost:80', 'http://localhost:80/', 'http://localhost:80/rest', 'http://localhost:80/rest/$catalog', 'http://localhost:80/rest/$catalog/$all', 'http://localhost/rest/%24catalog'])
      expect(serverOf(url)).toEqual({ baseUrl: 'http://localhost', restPath: '/rest' });
    expect(serverOf('https://h.example/app/rest/$catalog').baseUrl).toBe('https://h.example/app');
  });
});
