// Serves the repo root the way Cloudflare Pages does for this site (no build step):
// static files, directory index.html, trailing-slash redirects, and `_headers` rules.
// Test-only extra: POST /__override?path=/x with a body replaces that file's content
// (simulates a redeploy); DELETE /__override clears overrides.
// Usage: node tests/e2e/static-site.mjs [port]   (default 8788)
import { createServer } from 'node:http';
import { readFileSync, statSync, existsSync } from 'node:fs';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../../..');
const PORT = Number(process.argv[2] || 8788);
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm', '.bin': 'application/octet-stream', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8',
};

/** Minimal `_headers` parser: unindented line = URL pattern (`*` splat), indented `Name: value` lines below it. */
function loadRules() {
  const rules = [];
  const file = join(ROOT, '_headers');
  if (!existsSync(file)) return rules;
  let cur = null;
  for (const raw of readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue;
    if (!/^\s/.test(raw)) {
      const pattern = raw.trim();
      const re = new RegExp('^' + pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$');
      cur = { pattern, re, headers: [] };
      rules.push(cur);
    } else if (cur) {
      const i = raw.indexOf(':');
      cur.headers.push([raw.slice(0, i).trim(), raw.slice(i + 1).trim()]);
    }
  }
  return rules;
}

const overrides = new Map();

createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/__override') {
    if (req.method === 'DELETE') { overrides.clear(); res.end('cleared'); return; }
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => { overrides.set(url.searchParams.get('path'), body); res.end('ok'); });
    return;
  }
  const path = decodeURIComponent(url.pathname);
  // apply matching _headers rules (Cloudflare joins duplicates with ", ")
  const headers = {};
  for (const r of loadRules()) if (r.re.test(path)) for (const [k, v] of r.headers) headers[k] = headers[k] ? `${headers[k]}, ${v}` : v;
  const send = (status, body, type) => {
    res.writeHead(status, { ...headers, 'Content-Type': type, 'Content-Length': Buffer.byteLength(body) });
    res.end(req.method === 'HEAD' ? undefined : body);
  };
  if (/(^|\/)(\.git|node_modules)(\/|$)/.test(path)) return send(404, 'Not found', 'text/plain');
  let file = normalize(join(ROOT, path));
  if (!file.startsWith(ROOT + sep) && file !== ROOT) return send(404, 'Not found', 'text/plain');
  try {
    if (statSync(file).isDirectory()) {
      if (!path.endsWith('/')) {
        res.writeHead(308, { Location: path + '/' + url.search });
        res.end();
        return;
      }
      file = join(file, 'index.html');
    }
    const key = path.endsWith('/') ? path + 'index.html' : path;
    const body = overrides.has(key) ? Buffer.from(overrides.get(key)) : readFileSync(file);
    send(200, body, MIME[extname(file).toLowerCase()] ?? 'application/octet-stream');
  } catch {
    send(404, 'Not found', 'text/plain');
  }
}).listen(PORT, () => console.log(`static site on http://localhost:${PORT}/ (root ${ROOT})`));
