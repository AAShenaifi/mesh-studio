// Copy the iPhone web bundle (dist-ios, from `npm run build:ios`) into the iOS project as WebApp/.
// The iOS app serves WebApp/ from http://127.0.0.1 on the phone (MeshStudio-iOS/Sources/LocalWebServer.swift).
// Usage: node scripts/copy-ios-bundle.mjs [path to MeshStudio-iOS]   (default: ../MeshStudio-iOS)
import { cpSync, existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const src = resolve('dist-ios');
const iosDir = resolve(process.argv[2] ?? process.env.MESH_IOS_DIR ?? '../MeshStudio-iOS');
const dest = join(iosDir, 'WebApp');

// Website-only files, and the W50 print-guardian models that only the desktop app uses.
const SKIP = new Set(['_headers', '_redirects', '404.html', 'ai', 'tools']);
const MAX_FILE = 95 * 1024 * 1024; // GitHub refuses files over 100 MB

if (!existsSync(join(src, 'index.html'))) throw new Error(`No build in ${src}: run "npm run build:ios" first.`);
if (!existsSync(join(iosDir, 'project.yml'))) throw new Error(`${iosDir} is not the MeshStudio-iOS project (no project.yml).`);

rmSync(dest, { recursive: true, force: true });
for (const name of readdirSync(src)) {
  if (SKIP.has(name)) continue;
  cpSync(join(src, name), join(dest, name), { recursive: true });
}

let files = 0, bytes = 0, largest = ['', 0];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name), s = statSync(p);
    if (s.isDirectory()) { walk(p); continue; }
    files++; bytes += s.size;
    if (s.size > largest[1]) largest = [p, s.size];
    if (s.size > MAX_FILE) throw new Error(`${p} is ${(s.size / 1048576).toFixed(1)} MB: too big for a GitHub repo.`);
  }
};
walk(dest);
console.log(`WebApp: ${files} files, ${(bytes / 1048576).toFixed(1)} MB -> ${dest}`);
console.log(`Largest: ${largest[0]} (${(largest[1] / 1048576).toFixed(1)} MB)`);
