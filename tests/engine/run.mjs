// Bundles an engine test (TypeScript) with rolldown (ships with Vite) and runs it in Node.
// Usage: node tests/engine/run.mjs <name>   (runs tests/engine/<name>.test.ts; no name = all)
import { build } from 'rolldown';
import { readdirSync, mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '.out');
mkdirSync(out, { recursive: true });
const names = process.argv[2] ? [process.argv[2]] : readdirSync(here).filter((f) => f.endsWith('.test.ts')).map((f) => f.replace('.test.ts', ''));
let failed = 0;
for (const name of names) {
  const file = join(out, `${name}.mjs`);
  await build({
    input: join(here, `${name}.test.ts`), platform: 'node', logLevel: 'silent',
    external: ['replicad', 'replicad-opencascadejs'],
    output: { file, format: 'esm', banner: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  });
  console.log(`\n=== ${name}`);
  const res = spawnSync(process.execPath, [file], { stdio: 'inherit', cwd: join(here, '..', '..') });
  if (res.status !== 0) failed++;
}
process.exit(failed ? 1 : 0);
