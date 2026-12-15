import { defineConfig, type Plugin, type Connect } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Same headers as public/_headers in production (Cloudflare Pages).
// COOP/COEP turn on cross-origin isolation (SharedArrayBuffer for multi-threaded Wasm).
const ISOLATION_HEADERS: Record<string, string> = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'same-site',
};

/** The website's Content-Security-Policy, same as public/_headers (preview server only: the dev server's
 *  hot reload needs more). Not sent by the desktop app, whose server is server.py. */
const WEB_CSP = "default-src 'self' data: blob:; script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob:; style-src 'self' 'unsafe-inline' blob:; connect-src 'self' data: blob:; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data:; worker-src 'self' blob:; frame-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'";

/** Send the isolation headers from the dev and preview servers, like production does. */
function isolation(): Plugin {
  const handler: Connect.NextHandleFunction = (_req, res, next) => {
    for (const [k, v] of Object.entries(ISOLATION_HEADERS)) res.setHeader(k, v);
    next();
  };
  return {
    name: 'mesh-studio:isolation-headers',
    configureServer(server) {
      server.middlewares.use(handler);
    },
    configurePreviewServer(server) {
      server.middlewares.use(handler);
      if (process.env.VITE_MESH_TARGET !== 'desktop') server.middlewares.use((_req, res, next) => { res.setHeader('Content-Security-Policy', WEB_CSP); next(); });
    },
  };
}

export default defineConfig({
  // Served from the root of https://mesh.aashenaifi.com/
  base: '/',
  plugins: [isolation(), react(), tailwindcss()],
  server: {
    port: 5173,
    // Dev only: the AI designer's backend lives in the desktop server (server.py, default port 8765).
    // The page's dev Origin is dropped so the server treats the call as coming from its own page.
    proxy: {
      '/api/ai': {
        target: `http://127.0.0.1:${process.env.MESH_API_PORT ?? '8765'}`,
        changeOrigin: true,
        configure: (proxy) => proxy.on('proxyReq', (req) => req.removeHeader('origin')),
      },
    },
  },
  preview: { port: 4173 },
  worker: { format: 'es' },
  // Pre-bundle lazily used deps so the dev server never reloads the page mid-session.
  optimizeDeps: { include: ['manifold-3d', 'jszip', 'three-mesh-bvh', 'three/addons/exporters/GLTFExporter.js', 'three/addons/loaders/SVGLoader.js', 'occt-import-js'] },
  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 1500,
    rolldownOptions: {
      output: {
        codeSplitting: {
          // Core three.js only: loaders/exporters under examples/ stay with the lazy code that uses them.
          groups: [{ name: 'three', test: /node_modules[\\/]three[\\/](build|src)[\\/]/ }],
        },
      },
    },
  },
});
