#!/usr/bin/env node
// Enforces the package boundaries of the design: who may import what.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const core = /^@miyako\/four-d$/;
const rules = {
  'four-d': [],
  'four-d-offline': [core, { file: 'node.ts', allow: /^node:sqlite$/ }],
  'four-d-capacitor': [core, /^@miyako\/four-d-offline$/, { file: 'platform.ts', allow: /^@capacitor\/core$/ }, { file: 'auto.ts', allow: /^@(capacitor|capacitor-community|aparajita)\// }],
  'four-d-codegen': [core, /^node:/],
  'four-d-angular': [core, /^@angular\/(core|router)$/],
  'four-d-react': [core, /^react$/],
  'four-d-vue': [core, /^vue$/],
  'four-d-ionic': [core, /^@miyako\/four-d-(offline|capacitor)$/],
};
const files = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : []));
const problems = [];
let count = 0;
for (const name of readdirSync(join(root, 'packages'))) {
  if (!rules[name]) { problems.push(`packages/${name} has no boundary rule`); continue; }
  const src = join(root, 'packages', name, 'src');
  const manifest = JSON.parse(readFileSync(join(root, 'packages', name, 'package.json'), 'utf8'));
  const declared = new Set([...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.peerDependencies ?? {})]);
  for (const file of files(src)) {
    count++;
    for (const [, target] of readFileSync(file, 'utf8').matchAll(/(?:^\s*(?:import|export)\b[^;'"]*?\bfrom\s*|^\s*import\s*|\bimport\(\s*)'([^']+)'/gm)) {
      if (target.startsWith('.')) { if (!join(file, '..', target).startsWith(src)) problems.push(`${relative(root, file)} leaves its package: ${target}`); continue; }
      const allowed = rules[name].some((r) => (r instanceof RegExp ? r.test(target) : relative(src, file) === r.file && r.allow.test(target)));
      if (!allowed) problems.push(`${relative(root, file)} must not import ${target}`);
      const pkg = target.split('/').slice(0, target.startsWith('@') ? 2 : 1).join('/');
      if (!target.startsWith('node:') && !declared.has(pkg)) problems.push(`${name} uses ${pkg} without declaring it`);
    }
  }
}
if (problems.length) { console.error([...new Set(problems)].join('\n')); process.exit(1); }
console.log(`boundaries respected (${count} files)`);
