// Bundles an engine test (TypeScript) with rolldown (ships with Vite) and runs it in Node.
// Usage: node tests/engine/run.mjs <name>   (runs tests/engine/<name>.test.ts; no name = all)
import { build } from 'rolldown';
import { readdirSync, mkdirSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Vite's "?raw" imports (file contents as a string), used by the slicer's setting definitions.
const raw = {
  name: 'raw',
  resolveId(id, importer) {
    if (id.endsWith('?raw')) return `\0raw:${resolve(importer ? dirname(importer) : '.', id.slice(0, -4))}`;
    return null;
  },
  load(id) {
    if (id.startsWith('\0raw:')) return { code: `export default ${JSON.stringify(readFileSync(id.slice(5), 'utf8'))};`, moduleType: 'js' };
    return null;
  },
};

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '.out');
mkdirSync(out, { recursive: true });
const names = process.argv[2] ? [process.argv[2]] : readdirSync(here).filter((f) => f.endsWith('.test.ts')).map((f) => f.replace('.test.ts', ''));
let failed = 0;
for (const name of names) {
  const file = join(out, `${name}.mjs`);
  await build({
    input: join(here, `${name}.test.ts`), platform: 'node', logLevel: 'silent',
    external: ['replicad', 'replicad-opencascadejs'], plugins: [raw],
    output: { file, format: 'esm', codeSplitting: false, banner: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  });
  console.log(`\n=== ${name}`);
  const res = spawnSync(process.execPath, [file], { stdio: 'inherit', cwd: join(here, '..', '..') });
  if (res.status !== 0) failed++;
}
process.exit(failed ? 1 : 0);
