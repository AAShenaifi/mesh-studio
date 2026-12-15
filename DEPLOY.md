# Deploying Mesh Studio (mesh.aashenaifi.com)

The website is a static Cloudflare Pages project built from the root of the
`AAShenaifi/mesh-studio` repository on every push to `main`. The Windows desktop app is
published separately as a GitHub release asset.

## Cloudflare Pages settings (one-time)

Workers & Pages -> the Mesh Studio project -> Settings -> Builds & deployments:

| Setting | Value |
| --- | --- |
| Production branch | `main` |
| Root directory | *(empty: the repository root)* |
| Build command | `npm ci && npm run build` |
| Build output directory | `dist` |
| Environment variable | `NODE_VERSION` = `22` |

Do **not** set `VITE_MESH_TARGET`: without it the build is the website, with every
desktop-only feature left out (see `src/platform.ts`).

Custom domain: the project -> Custom domains -> `mesh.aashenaifi.com`.

Keep Cloudflare Web Analytics, Zaraz and Bot Fight Mode **off** for this site: they add
scripts or cookies, and the privacy statement promises there are none.

## What makes it work

- `public/_headers`: COOP `same-origin` + COEP `require-corp` + CORP `same-site`
  for the whole site (cross-origin isolation for multi-threaded Wasm), a
  Content-Security-Policy that blocks connections to any other server, and cache
  rules. Do not add third-party scripts, fonts or iframes: COEP blocks them, and the
  privacy statement promises there are none.
- `public/404.html`: missing paths get a real 404 instead of the app page.
- `public/openscad/`: the OpenSCAD engine (Wasm, JS, libraries), loaded by
  `src/features/scad/scad.worker.ts`.
- `public/manifest.webmanifest` + icon files: app icon, home-screen install.
- File size: Cloudflare Pages rejects any file over 25 MiB. The largest file in
  `dist/` is `replicad_single-*.wasm` at about 23 MB. Exact IGES-to-STEP conversion in
  CAD uses a 66 MB OpenCascade build, so only the desktop build includes it.

Check before pushing:

```bash
npm ci
npm run build
find dist -type f -size +24M        # must print nothing
npm run preview                     # http://localhost:4173/ (same isolation headers)
```

## Desktop app release

1. Build it from the desktop source (`build-exe.bat`, which sets `VITE_MESH_TARGET=desktop`).
2. GitHub -> AAShenaifi/mesh-studio -> Releases -> Draft a new release.
   Tag `v4.0.0`, title `Mesh Studio 4.0`, attach the file named exactly `MeshStudio-4.0.exe`,
   and publish it as the latest release.
3. The Download Desktop button links to
   `https://github.com/AAShenaifi/mesh-studio/releases/latest/download/MeshStudio-4.0.exe`.
   If a later version uses another file name, update `DESKTOP_EXE_URL` in `src/platform.ts`.
