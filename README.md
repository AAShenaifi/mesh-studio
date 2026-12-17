# Mesh Studio 4.0

Browser-based CAD / CAM studio (idea → part → G-code) at **https://mesh.aashenaifi.com**,
by aashenaifi. Eight workspaces share one scene (the desktop app adds a ninth, Printers):

* **Model**: mesh modelling, 104 generators, painting, print prep, lithophanes, assemblies.
* **Studio**: Blender-style modelling, sculpting, materials, lights, cameras, path-traced
  rendering, keyframe animation (MP4 export) and JavaScript add-ons.
* **CAD**: parametric part design on OpenCascade: constrained sketches, extrude / revolve / loft /
  sweep, fillet / chamfer / shell / hole / thread / text, patterns, mirror, planes, variables,
  feature tree, exact STEP in and out.
* **Render**: realistic renders of the CAD part.
* **Slice**: CuraEngine slicing for 75 current printers plus the 313-printer Cura library and your
  own, filaments, process presets and all Cura settings, multi-colour (AMS, MMU3, CFS, ACE…),
  per-object settings, G-code preview and export.
* **Resin**: LCD / SLA printing: supports, hollowing, layer pictures.
* **Draft**: 2D drafting: lines, arcs, dimensions, layers, DXF.
* **CAM**: CNC milling, drilling, engraving and laser / plasma / knife toolpaths, and GRBL machine
  control over USB (Web Serial, Chrome or Edge).

## Privacy

**All your data stays on your device. Your designs, files and settings are never shared with the author or sent online.**

* Everything runs in your browser. Files you open are never uploaded.
* Your work is saved only in your browser's own storage (IndexedDB and local storage) and in the
  files you choose to download.
* There are no accounts, no analytics, no tracking, no cookies and no third-party scripts, fonts
  or CDNs. The site only serves the app itself (code, fonts, engines). Like any website, the host
  (Cloudflare) sees visitors' IP addresses and browsers when those files download.
* The site's Content-Security-Policy (`public/_headers`) makes the browser refuse connections to any
  other server, so even add-on scripts or a shared CAD part file cannot send data elsewhere.
* The website turns off every feature that talks to other machines over a network: printer
  control over your network, the Epsilon W50 panel, the AI designer, model search, live
  collaboration and the phone link. Those work only in the desktop app below, which runs on your
  own PC. (CAM machine control talks to a machine plugged into your computer by USB.)
* Download Desktop downloads a file from GitHub; other links you click open their sites.
* Clearing this site's data in your browser deletes your saved work. Download anything you want
  to keep (project files, or Cloud › Backup › Download whole workspace).

## Desktop app (Windows)

Use the **Download Desktop** button at the top of the app, or download `MeshStudio-4.0.exe` from
[Releases](https://github.com/AAShenaifi/mesh-studio/releases/latest). It is one file: double-click
to run (Windows may ask you to confirm an app from an unknown publisher, because the file is not
code-signed). The desktop app adds the features listed above that the website leaves out. It serves
the same interface from a small local server on your PC (127.0.0.1:8765), keeps its data in
`%LOCALAPPDATA%\EpsilonStudio`, and only contacts other machines when you use those features.

Stack: React 19, TypeScript, Vite, Tailwind CSS 4, Radix UI, Zustand, Three.js
with @react-three/fiber and drei, manifold-3d (Wasm), occt-import-js
(OpenCascade Wasm), replicad, three-mesh-bvh, JSZip. The OpenSCAD Wasm build and font
pack used for generators and text live in `public/openscad/`.

## Features

| Area | What you can do |
| --- | --- |
| Open | STL (binary/ASCII), OBJ (+MTL colours), GLB/glTF (+.bin/textures), 3MF (colours, components, units, Bambu/Prusa painting), PLY, AMF, VRML, STEP/IGES/BREP (OpenCascade, quality preset), SVG and PNG/JPG (extrusion), ZIP of any of these. Drag-and-drop anywhere or Open. |
| Scene | Snapping while moving (to steps, to other objects' sides/centres, onto the grid; all adjustable), linear / grid / circular patterns, feature-edges overlay (K), measure (M) like Bambu Studio / PrusaSlicer: live hover preview, snapping to corners, edge midpoints and hole centres, edge length, hole diameter/radius, face area, distances, angles with arcs, click a value to copy; arrange / align / distribute, many objects, object list (rename, hide), click / Shift-click selection, move/rotate/scale gizmo (W/E/R, snapping), numeric position/rotation/scale/size, drop to grid, center, duplicate, delete, undo/redo for every edit. |
| Edit | Analysis (volume, area, watertight check, open/non-manifold edges, pieces, floating parts, wall thickness, weight + filament estimate), Repair (fills holes), Fix normals, Merge overlaps, plane Cut/split with gizmo, tilt, drawn cut line, gap, keep upper/lower, lay-flat, slabs, connectors (plug/dowel, prism/frustum, circle/square/hexagon/triangle, tolerances, click placement), dovetail, Split into parts / merge, Simplify, Smooth, Extrude down, Brim ears, Booleans (union/subtract/intersect), Hollow (constant wall, drain hole), Resize (percent, exact, stretch, fit box, unit fixes), Rotate 90° / Mirror, Drill (through/blind, countersink), Add text (engrave/emboss incl. Arabic) on the top face or projected onto any curved surface by clicking (text or SVG, own colour). |
| Paint | Palette editing, brush and bucket fill (stops at sharp edges), paint by height range, paint/reset selection, split by colour (optionally closed), lay flat by clicking a face, auto orient for printing (Bambu's algorithm) or largest face down, overhang shading. Colours survive cuts, booleans and repair, and export to 3MF/OBJ/GLB. |
| Create | Box/cylinder/sphere/cone, 104 OpenSCAD generators (search, categories, favourites; switch clicker with keycaps, custom keycaps, QR codes, bento trays, photo frames, polyhedral dice, spinning ornaments, vases, lanterns, filament swatches, fit tests, print-in-place hinges, text rings, boxes, bins, gears, rack & pinion, planetary set, pulleys, sprockets, threads, containers, funnels, SKÅDIS, Gridfinity, fasteners, brackets, electronics, toys, Braille and laser parts) with live parameters and .scad download, blank OpenSCAD model, SVG extrusion, Image import dialog for PNG/JPG (live selection overlay, Levels, Invert, Smooth, Contour or Relief/lithophane (flat, curved or a cylinder lamp shade), image colours on top, live 3D preview, re-tune later); the prompt-to-OpenSCAD AI designer is in the desktop app. |
| Export | 3MF for Bambu Studio / PrusaSlicer (painting → filament slots), standard 3MF (colours, units), STEP (solid for CAD with true round faces: holes, cylinders, cones, spheres and tori come back as real surfaces with circle edges; checked against OpenCascade), OpenSCAD (.scad polyhedron), PLY, AMF, SVG / DXF outlines for laser cutting, STL binary/ASCII, OBJ+MTL, GLB; scope selected/visible/all; one file or one per object (zip); units; up axis; non-watertight warning with Repair all; PNG snapshot. |

| Model (added Oct 2026) | Fillet / chamfer on picked edges, round rims or every sharp edge (inside corners are filled); fit / tolerance (holes grow, pegs shrink, faces move in by a clearance); split for the print bed (printer presets, dowel pins or plugs); support pillars under overhangs; sketch and extrude with typed dimensions (rectangle, circle, polygon, slot, ring, points) as a new object, pocket or boss; symmetrize across X/Y/Z; live boolean preview; face snapping while moving (real surfaces, not only boxes). |
| Text extras | Outline-only letters, curved (arc) baseline, saved text / logo presets. |
| Interface | One icon set in every tab: icon sub-tabs and tool headers, icon toolbar, the same icon for the same action on every button (Export, Delete, Apply, Paint…), icons on Slice setting groups, CAM / Studio / CAD panels and dialogs. "Find a tool" search over every Model tool (press /, Enter opens it), start card with quick actions in an empty workspace. |
| Project | Autosave in the browser (restored on reload), .meshstudio project files (Ctrl+S), new empty scene. |
| Workflow (Oct 2026) | Model / CAD / Slice tabs; copy, cut and paste objects (Ctrl+C / X / V, offset copies); paste a picture to make a lithophane; parameters of generated objects float over the model (minimise to a pill; "Edit parameters" in Selection). |
| Lithophanes | 3dp.rocks-style maker: flat, rounded, circle, oval, heart, hexagon, outer / inner curve, cylinder lamp, tapered lamp shade, globe / moon lamp; frame, foot to stand, hanger hole, brightness / contrast / gamma, negative, mirror, mesh detail; live 3D and backlit previews; re-tune later. Every shape is one closed solid. |
| Assembly | Flush / concentric / parallel mates (one-shot placement), engineering materials (plastics, metals, wood), bill of materials with mass (CSV), interference check, exploded view. |
| CAD | Sketches on planes, offset planes or flat faces: line, rectangle, centre rectangle, circle, 3-point arc, polygon, slot, point, sketch fillet, trim, construction geometry; constraints (coincident, horizontal, vertical, parallel, perpendicular, equal, tangent, concentric, midpoint, symmetric, fix) and dimensions (length, distance, diameter, radius, angle) solved live with degrees of freedom shown; dimensions and every feature value accept formulas over named variables. Features: extrude (blind, mid-plane, two sides, through all, draft; new / add / cut / intersect; pick regions), revolve, loft, sweep, fillet, chamfer, shell, hole (simple / counterbore / countersink), thread (external / internal), text (emboss / engrave), linear and circular patterns, mirror, reference planes, box / cylinder / sphere / cone / torus. Feature tree with edit, rename, suppress, reorder, roll back; undo / redo; mass properties by material; STEP import as editable bodies, exact STEP export, STL export, .mscad part files; Send to Model / Print. |
| Slice | CuraEngine (WebAssembly) with Cura's setting formulas evaluated in the page. 75 printers (Bambu Lab X1C/X1E/P1S/P1P/P2S/A1/A1 mini/H2D/H2S, Prusa CORE One/MK4S/MK4/MK3S+/MINI+/XL, Creality K2 Plus/K2 Pro/K1 Max/K1C/K1/Hi/Ender-3 V3 family/Ender-3/Ender-5 S1/CR-10 SE, Elegoo, Anycubic, QIDI, Voron, RatRig, Sovol, FlashForge, Snapmaker, UltiMaker, Raise3D, Artillery…), the classic Cura library (313), custom printers (bed, firmware, start / end / tool-change G-code). Filaments (generic and brand profiles, custom), nozzles, plates, process presets 0.08–0.28 mm, quick tabs and all 577 Cura settings with search. Multi-colour from painted models (colour → filament mapping, painted depth), AMS / AMS lite / MMU3 / CFS / ACE Pro / QIDI Box / IFS / CANVAS / tool changers, prime tower, Bambu AMS change sequences (experimental). Per-object settings and modifier / support blocker / enforcer volumes. Supports (normal and tree), brim / raft, vase mode, ironing, fuzzy skin, adaptive layers. Preview: layers and moves, line type / filament / speed / width / layer height colours, travel, time per feature, filament, weight and cost, thumbnail. Pause / filament change / custom G-code at a layer. Export .gcode (with thumbnails and progress) and Bambu .gcode.3mf (experimental). Import PrusaSlicer / SuperSlicer .ini, Orca / Bambu Studio / Creality Print .json and .3mf projects, Cura .cfg / .curaprofile; open G-code from any slicer. |
| Studio: modelling | Polygon meshes with quads and n-gons. Object mode (G / R / S with X / Y / Z, typed values, Ctrl snapping, Esc / right-click cancel; Shift+D, Ctrl+J join, P separate, Ctrl+A apply transform, origins, hide / unhide, shade smooth / flat / auto smooth, Ctrl+1…5 subdivision). Edit mode with vertex / edge / face select (click, Shift, box, Alt-click loops, Ctrl+Alt-click rings, L / Ctrl+L linked, more / less, non-manifold, sharp, random, X-ray): extrude (along the normal), extrude individual, inset, bevel edges (segments, shape) and vertices, loop cut with preview, subdivide, poke, fill, bridge loops, spin, merge (centre / cursor / collapse / by distance), delete and dissolve (vertices, edges, faces), flip / recalculate normals, triangulate, tris to quads, smooth, mirror, duplicate, separate; proportional editing (O, scroll for the radius). "Adjust last operation" panel for every tool; F3 search for every command; right-click menus; Shift+A add menu; 3D cursor (Shift+right-click). Primitives: plane, cube, circle, UV / ico / quad sphere, cylinder, cone, torus, tube, grid. |
| Studio: modifiers | Non-destructive stack (reorder, hide, apply): Subdivision Surface (Catmull-Clark), Mirror (bisect, merge), Array, Solidify, Bevel, Smooth, Displace (noise), Simple Deform (twist / bend / taper / stretch), Cast, Triangulate, Weld, Wireframe, Screw, Decimate, Voxel Remesh, Boolean (live, with a wire cutter object). |
| Studio: sculpt | Draw, Clay, Inflate, Blob, Crease, Smooth (Shift), Flatten, Fill, Scrape, Pinch, Grab, Layer and Mask brushes; radius (F) / strength (Shift+F), falloffs, spacing, X / Y / Z symmetry, subtract (Ctrl), pen pressure, front faces only; mask clear / invert / fill; subdivide and voxel remesh for detail. |
| Studio: render | Materials (base colour, metallic, roughness, transmission / glass, IOR, opacity, clearcoat, emission) with slots per face; point / sun / spot / area lights; cameras (focal length, clipping, depth of field, Track To); world (sky gradient, studio, colour, your own HDRI / EXR / image, strength, rotation). Viewport shading: wire, solid, material preview, Rendered (live path tracing). F12 path-traced (three-gpu-pathtracer) or fast render at any resolution with AgX / ACES / Neutral tone mapping, transparent background, save PNG. |
| Studio: animation | Keyframes on location / rotation / scale, light power and camera lens (I / Alt+I, auto-key), Bézier (auto-clamped) / linear / constant, timeline with playback (Space), frame range and fps, dope sheet (drag keys), turntable and camera-orbit helpers; Ctrl+F12 renders the animation to MP4 (H.264, VP9 or AV1 via WebCodecs) or a ZIP of PNG frames. |
| Studio: add-ons | JavaScript add-ons and scripts with a Blender-like API (meshes, objects, operators, modifiers, materials, keyframes, render settings) that can add commands with their own Adjust panels. Built in: spur gear, spring, rock generator, spiral staircase, circular array, scatter on surface. Install from a .js file or write one in the script editor; remembered in the browser. Blender's Python add-ons cannot run in a browser. |
| Studio: files | .mstudio scenes (autosaved), OBJ (keeps quads), STL, GLB with materials; import OBJ / STL / glTF; send to the Model tab (modifiers applied, colours by material) or straight to the slicer; bring objects in from the Model tab (quads rebuilt). |
| Studio: print check | Print tab for the active mesh, with modifiers applied, run on demand (Check): watertight, non-manifold edges, degenerate faces, floating and separate parts, internal cavities, overhangs past a chosen angle (with the number of faces that need support) and walls thinner than a chosen limit (thinnest wall shown). Viewport highlights you can hide: thin walls in red, support faces in amber, separate parts in cyan. One-click fixes, each a single undo step: recalculate normals, merge by distance, apply best orientation (turns the object so the fewest faces need support and sets it on the plate; not offered while keyframes, drivers or constraints control its transform), keep largest part and remove floating parts (vertex groups, shape keys and face sets follow the removal). |
| Estimate | Print time by printer and layer height, filament cost per kg. Painting splits only the triangles under the brush border (fine edges). 3MF keeps negative parts as editable negative volumes. |

Press `?` in the app for all keyboard shortcuts. Deployment: see DEPLOY.md.

## Run locally (Windows, macOS, Linux)

```bash
npm install
npm run dev
```

Open http://localhost:5173/. The dev and preview servers send the same
cross-origin isolation headers as production; the status bar shows
**Isolated ✓**.

| Script | What it does |
| --- | --- |
| `npm run dev` | Dev server (http://localhost:5173/) |
| `npm run build` | Type-check, then build to `dist/` (git-ignored) |
| `npm run preview` | Serve `dist/` at http://localhost:4173/ |
| `npm run typecheck` | TypeScript only |

Node 20.19+ (Cloudflare builds with Node 22).

`npm run build` makes the website. The desktop app's build (`build-exe.bat` in the desktop source)
sets `VITE_MESH_TARGET=desktop`, which turns the desktop-only features back on (see `src/platform.ts`).

## Tests

Headless Chromium end-to-end tests live in `tests/e2e/` (one file per phase,
fixtures generated at runtime in the temp folder, nothing binary committed):

```bash
npm run build && npm run preview          # in one terminal
node tests/e2e/run-all.mjs http://localhost:4173/
node tests/e2e/run-all.mjs http://localhost:4173/ phase6   # one suite
```

They use Playwright (`PLAYWRIGHT_MODULE` can point at its `index.mjs`) and save
screenshots to the temp folder (`SHOTS_DIR` to change it).

## Deploying to mesh.aashenaifi.com (Cloudflare Pages)

Mesh Studio is its own Cloudflare Pages project: push to `main` and Cloudflare
runs `npm ci && npm run build` at the repository root and publishes `dist/`. The
one-time project settings are in [DEPLOY.md](./DEPLOY.md).

## Layout

```
src/
  main.tsx, App.tsx, features.ts   entry, shell, feature registration
  scene/       object model, palette, geometry helpers (world boxes, transforms)
  store/       useSceneStore (objects, selection, undo), useAppStore (UI), useSettingsStore (persisted)
  loaders/     file pipeline, STL/OBJ/glTF parsers, file picker
  geometry/    Manifold kernel worker (cut, booleans, repair, hollow, primitives, extrusion, analysis)
  viewport/    R3F canvas, camera, grid, lights, object meshes, gizmo
  ui/          toolbar, tabs, sidebar, dialogs, shortcuts, primitives
  features/    analysis, cut, booleans, tools, paint, prep, export, formats (3MF/SVG/PNG),
               step (OpenCascade worker), scad (OpenSCAD worker), generators, ai (desktop), stats
  platform.ts  website vs desktop build switch, Download Desktop link
tests/e2e/     headless browser tests and fixture generators
```

## Ported code

Some features are translated from Bambu Studio (AGPL-3.0): simplify, auto
orient, cut connectors and dovetail, painted-3MF encoding, feature measure.
They live in `src/ported/` and are listed in [PORTED.md](./PORTED.md); Settings →
About links to the source.

## Licences of bundled engines

manifold-3d (Apache-2.0), occt-import-js / OpenCascade (LGPL-2.1, loaded as a
separate Wasm file), replicad (MIT) with its OpenCascade build
replicad-opencascadejs (LGPL-2.1, separate Wasm file), CuraEngine (AGPL-3.0,
compiled to WebAssembly by cura-wasm, MIT/AGPL) with Cura's fdmprinter /
fdmextruder definitions and the classic printer definitions (LGPL-3.0),
three.js and three-mesh-bvh (MIT), JSZip (MIT/GPL dual, used under MIT),
qrcode-generator (MIT), three-gpu-pathtracer (MIT), mp4-muxer (MIT). OpenSCAD (GPL-2) is a
separate Wasm file in `public/openscad/`, loaded by a worker.

