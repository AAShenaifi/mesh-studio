// Loads OpenCascade (replicad build) in Node for engine tests.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import * as r from 'replicad';

export async function initOC(): Promise<typeof r> {
  const require = createRequire(import.meta.url);
  const wasmPath = require.resolve('replicad-opencascadejs/wasm');
  const { default: opencascade } = (await import('replicad-opencascadejs')) as unknown as { default: (o: Record<string, unknown>) => Promise<unknown> };
  const oc = await opencascade({ wasmBinary: readFileSync(wasmPath) });
  r.setOC(oc as never);
  return r;
}

let failures = 0, passes = 0;
export function check(cond: boolean, msg: string) {
  console.log((cond ? 'PASS ' : 'FAIL ') + msg);
  if (cond) passes++;
  else failures++;
}
export function summary(): number {
  console.log(`\n${passes} passed, ${failures} failed`);
  return failures ? 1 : 0;
}
