import { BufferGeometry, Float32BufferAttribute, Mesh, MeshStandardMaterial, Scene, Uint32BufferAttribute } from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { useAppStore } from '../store/useAppStore';
import { droppedToGrid, useSceneStore } from '../store/useSceneStore';
import { createObject } from '../scene/create';
import { paletteIndexFor } from '../scene/palette';
import { saveBlob, safeName } from '../features/export/writers';
import { cid, newDoc, useCadStore } from './cadStore';
import { stepOfCad } from './engine/client';
import { meshFileToStl } from './importMesh';
import { soupOf } from './assembly/world';
import { splinePolyline } from './sketch/regions';
import type { CadDoc, ImportFeature, SkEntity, SkPoint, SketchFeature, Vec2 } from './types';

/** Polyline of an ellipse or spline entity for 2D export (line/circle/arc are written as exact DXF/SVG primitives). */
function curvePoly(e: SkEntity, pts: Map<string, SkPoint>): Vec2[] {
  if (e.t === 'ellipse') {
    const c = pts.get(e.c);
    if (!c) return [];
    const cs = Math.cos(e.rot), sn = Math.sin(e.rot), n = 96, out: Vec2[] = [];
    for (let i = 0; i <= n; i++) { const th = (i / n) * Math.PI * 2, x = e.rx * Math.cos(th), y = e.ry * Math.sin(th); out.push([c.x + x * cs - y * sn, c.y + x * sn + y * cs]); }
    return out;
  }
  if (e.t === 'spline') {
    const ctrl = e.pts.map((id) => pts.get(id)).filter((p): p is SkPoint => !!p).map((p): Vec2 => [p.x, p.y]);
    return ctrl.length >= 2 ? splinePolyline(ctrl, !!e.closed) : [];
  }
  return [];
}


/** Puts the part in the Model workspace (replacing the copy it was opened from). */
export function sendToModel(then: 'model' | 'slice' = 'model') {
  const s = useCadStore.getState();
  const bodies = s.build?.bodies ?? [];
  if (!bodies.length) {
    useCadStore.setState({ buildError: 'Nothing to send yet: make a solid first (sketch + extrude).' });
    return;
  }
  const scene = useSceneStore.getState();
  const palette = [...scene.palette];
  const color = paletteIndexFor(palette, s.doc.color);
  if (palette.length !== scene.palette.length) useSceneStore.setState({ palette });
  const positions = soupOf(bodies);
  const faceColors = new Uint16Array(positions.length / 9).fill(color);
  const source = { kind: 'tool' as const, fileName: `${s.doc.name}.mscad`, cad: { docId: s.doc.id, doc: structuredClone(s.doc) }, material: s.doc.material };
  const old = s.linkedObjectId ? scene.objects.find((o) => o.id === s.linkedObjectId) : undefined;
  if (old) {
    // keep where the user placed it; CAD geometry is re-centred like every object
    const obj = createObject(old.name, positions, faceColors, source, 'keep');
    const placed = { ...obj, id: old.id, position: old.position, rotation: old.rotation, scale: old.scale, visible: old.visible };
    scene.replaceObjects(`Update ${old.name} from CAD`, [old.id], [placed]);
  } else {
    const obj = droppedToGrid(createObject(s.doc.name, positions, faceColors, source, 'beside'));
    scene.addObjects(`Add ${s.doc.name} from CAD`, [obj]);
    useCadStore.setState({ linkedObjectId: obj.id });
  }
  useAppStore.getState().setReady(`${s.doc.name} sent to ${then === 'slice' ? 'the slicer' : 'Model'}`);
  useAppStore.getState().setWorkspace(then);
}

export async function exportStep() {
  const s = useCadStore.getState();
  try {
    useCadStore.setState({ building: true });
    const r = await stepOfCad(s.doc);
    saveBlob(`${safeName(s.doc.name)}.step`, r.step, 'model/step');
  } catch (e) {
    useCadStore.setState({ buildError: e instanceof Error ? e.message : String(e) });
  } finally {
    useCadStore.setState({ building: false });
  }
}

export function exportStl() {
  const s = useCadStore.getState();
  const buf = stlOfBuild();
  if (buf) saveBlob(`${safeName(s.doc.name)}.stl`, buf, 'model/stl');
}

/** Binary STL of the current build's bodies, or null when there is no solid yet. */
export function stlOfBuild(): ArrayBuffer | null {
  const soup = soupOf(useCadStore.getState().build?.bodies ?? []);
  if (!soup.length) return null;
  const n = soup.length / 9;
  const buf = new ArrayBuffer(84 + n * 50);
  const dv = new DataView(buf);
  dv.setUint32(80, n, true);
  let o = 84;
  for (let t = 0; t < n; t++) {
    const p = soup.subarray(t * 9, t * 9 + 9);
    const ax = p[3]! - p[0]!, ay = p[4]! - p[1]!, az = p[5]! - p[2]!, bx = p[6]! - p[0]!, by = p[7]! - p[1]!, bz = p[8]! - p[2]!;
    let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    dv.setFloat32(o, nx, true); dv.setFloat32(o + 4, ny, true); dv.setFloat32(o + 8, nz, true);
    o += 12;
    for (let k = 0; k < 9; k++) { dv.setFloat32(o, p[k]!, true); o += 4; }
    o += 2;
  }
  return buf;
}

export function exportObj() {
  const s = useCadStore.getState();
  const bodies = s.build?.bodies ?? [];
  if (!bodies.length) return;
  const lines: string[] = [`# Mesh Studio CAD OBJ export: ${s.doc.name}`];
  let vOff = 1;
  bodies.forEach((b, bi) => {
    lines.push(`o ${safeName(s.doc.name)}_body_${bi + 1}`);
    const nv = b.vertices.length / 3;
    for (let i = 0; i < nv; i++) {
      lines.push(`v ${b.vertices[i * 3]!.toFixed(5)} ${b.vertices[i * 3 + 1]!.toFixed(5)} ${b.vertices[i * 3 + 2]!.toFixed(5)}`);
    }
    for (let i = 0; i < nv; i++) {
      lines.push(`vn ${b.normals[i * 3]!.toFixed(5)} ${b.normals[i * 3 + 1]!.toFixed(5)} ${b.normals[i * 3 + 2]!.toFixed(5)}`);
    }
    for (let i = 0; i + 2 < b.triangles.length; i += 3) {
      const a = b.triangles[i]! + vOff;
      const b2 = b.triangles[i + 1]! + vOff;
      const c = b.triangles[i + 2]! + vOff;
      lines.push(`f ${a}//${a} ${b2}//${b2} ${c}//${c}`);
    }
    vOff += nv;
  });
  saveBlob(`${safeName(s.doc.name)}.obj`, lines.join('\n') + '\n', 'text/plain');
}

export async function exportGlb() {
  const s = useCadStore.getState();
  const bodies = s.build?.bodies ?? [];
  if (!bodies.length) return;
  const scene = new Scene();
  const mat = new MeshStandardMaterial({ color: s.doc.color, roughness: 0.45, metalness: 0.1 });
  const geos: BufferGeometry[] = [];
  bodies.forEach((b, bi) => {
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(b.vertices, 3));
    g.setAttribute('normal', new Float32BufferAttribute(b.normals, 3));
    g.setIndex(new Uint32BufferAttribute(b.triangles, 1));
    geos.push(g);
    const mesh = new Mesh(g, mat);
    mesh.name = `${safeName(s.doc.name)}_body_${bi + 1}`;
    scene.add(mesh);
  });
  try {
    const exporter = new GLTFExporter();
    const glb = await new Promise<ArrayBuffer>((resolve, reject) => {
      exporter.parse(scene, (res) => resolve(res as ArrayBuffer), reject, { binary: true });
    });
    saveBlob(`${safeName(s.doc.name)}.glb`, glb, 'model/gltf-binary');
  } catch (e) {
    useCadStore.setState({ buildError: e instanceof Error ? e.message : String(e) });
  } finally {
    geos.forEach((g) => g.dispose());
    mat.dispose();
  }
}

function targetSketchForExport(): { sk: SketchFeature; entities: SkEntity[] } | null {
  const s = useCadStore.getState();
  let sk: SketchFeature | undefined;
  if (s.mode.kind === 'sketch') {
    const sid = s.mode.id;
    sk = s.doc.features.find((f): f is SketchFeature => f.type === 'sketch' && f.id === sid);
  }
  if (!sk) {
    sk = [...s.doc.features].reverse().find((f): f is SketchFeature => f.type === 'sketch');
  }
  if (!sk) {
    useCadStore.setState({ buildError: 'Create a sketch first to export 2D DXF or SVG.' });
    return null;
  }
  const entities = s.build?.solved[sk.id]?.entities ?? sk.entities;
  return { sk, entities };
}

export function exportSketchDxf() {
  const hit = targetSketchForExport();
  if (!hit) return;
  const { sk, entities } = hit;
  const pts = new Map(entities.filter((e): e is SkPoint => e.t === 'point').map((p) => [p.id, p]));
  const out: string[] = ['0', 'SECTION', '2', 'ENTITIES'];
  for (const e of entities) {
    if (e.t === 'point' || e.construction) continue;
    if (e.t === 'line') {
      const a = pts.get(e.a), b = pts.get(e.b);
      if (!a || !b) continue;
      out.push('0', 'LINE', '8', '0', '10', a.x.toFixed(6), '20', a.y.toFixed(6), '11', b.x.toFixed(6), '21', b.y.toFixed(6));
    } else if (e.t === 'circle') {
      const c = pts.get(e.c);
      if (!c) continue;
      out.push('0', 'CIRCLE', '8', '0', '10', c.x.toFixed(6), '20', c.y.toFixed(6), '40', e.r.toFixed(6));
    } else if (e.t === 'arc') {
      const c = pts.get(e.c), a = pts.get(e.a), b = pts.get(e.b);
      if (!c || !a || !b) continue;
      const r = Math.hypot(a.x - c.x, a.y - c.y);
      const a0 = ((Math.atan2(a.y - c.y, a.x - c.x) * 180) / Math.PI + 360) % 360;
      const a1 = ((Math.atan2(b.y - c.y, b.x - c.x) * 180) / Math.PI + 360) % 360;
      out.push('0', 'ARC', '8', '0', '10', c.x.toFixed(6), '20', c.y.toFixed(6), '40', r.toFixed(6), '50', a0.toFixed(6), '51', a1.toFixed(6));
    } else if (e.t === 'ellipse' || e.t === 'spline') {
      const poly = curvePoly(e, pts);
      for (let i = 0; i + 1 < poly.length; i++) {
        out.push('0', 'LINE', '8', '0', '10', poly[i]![0].toFixed(6), '20', poly[i]![1].toFixed(6), '11', poly[i + 1]![0].toFixed(6), '21', poly[i + 1]![1].toFixed(6));
      }
    }
  }
  out.push('0', 'ENDSEC', '0', 'EOF', '');
  saveBlob(`${safeName(sk.name)}.dxf`, out.join('\n'), 'application/dxf');
}

export function exportSketchSvg() {
  const hit = targetSketchForExport();
  if (!hit) return;
  const { sk, entities } = hit;
  const pts = new Map(entities.filter((e): e is SkPoint => e.t === 'point').map((p) => [p.id, p]));
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const grow = (x: number, y: number) => {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };
  for (const e of entities) {
    if (e.t === 'point' || e.construction) continue;
    if (e.t === 'line') {
      const a = pts.get(e.a), b = pts.get(e.b);
      if (a) grow(a.x, a.y);
      if (b) grow(b.x, b.y);
    } else if (e.t === 'circle') {
      const c = pts.get(e.c);
      if (c) { grow(c.x - e.r, c.y - e.r); grow(c.x + e.r, c.y + e.r); }
    } else if (e.t === 'arc') {
      const c = pts.get(e.c), a = pts.get(e.a), b = pts.get(e.b);
      if (c && a && b) {
        const r = Math.hypot(a.x - c.x, a.y - c.y);
        grow(c.x - r, c.y - r); grow(c.x + r, c.y + r);
      }
    } else if (e.t === 'ellipse' || e.t === 'spline') {
      for (const p of curvePoly(e, pts)) grow(p[0], p[1]);
    }
  }
  if (!Number.isFinite(minX)) { minX = -10; minY = -10; maxX = 10; maxY = 10; }
  const pad = Math.max(2, Math.hypot(maxX - minX, maxY - minY) * 0.05);
  const w = maxX - minX + pad * 2;
  const h = maxY - minY + pad * 2;
  const fx = (x: number) => (x - minX + pad).toFixed(4);
  const fy = (y: number) => (maxY - y + pad).toFixed(4);
  const els: string[] = [];
  for (const e of entities) {
    if (e.t === 'point' || e.construction) continue;
    if (e.t === 'line') {
      const a = pts.get(e.a), b = pts.get(e.b);
      if (!a || !b) continue;
      els.push(`  <line x1="${fx(a.x)}" y1="${fy(a.y)}" x2="${fx(b.x)}" y2="${fy(b.y)}" />`);
    } else if (e.t === 'circle') {
      const c = pts.get(e.c);
      if (!c) continue;
      els.push(`  <circle cx="${fx(c.x)}" cy="${fy(c.y)}" r="${e.r.toFixed(4)}" />`);
    } else if (e.t === 'arc') {
      const c = pts.get(e.c), a = pts.get(e.a), b = pts.get(e.b);
      if (!c || !a || !b) continue;
      const r = Math.hypot(a.x - c.x, a.y - c.y);
      const a0 = Math.atan2(a.y - c.y, a.x - c.x);
      let sw = Math.atan2(b.y - c.y, b.x - c.x) - a0;
      while (sw <= 0) sw += Math.PI * 2;
      const large = sw > Math.PI ? 1 : 0;
      // CAD CCW becomes SVG sweep-flag=0 after Y-flip
      els.push(`  <path d="M ${fx(a.x)} ${fy(a.y)} A ${r.toFixed(4)} ${r.toFixed(4)} 0 ${large} 0 ${fx(b.x)} ${fy(b.y)}" />`);
    } else if (e.t === 'ellipse' || e.t === 'spline') {
      const poly = curvePoly(e, pts);
      if (poly.length < 2) continue;
      const d = poly.map((p, i) => `${i ? 'L' : 'M'} ${fx(p[0])} ${fy(p[1])}`).join(' ');
      els.push(`  <path d="${d}${e.t === 'ellipse' || (e.t === 'spline' && e.closed) ? ' Z' : ''}" />`);
    }
  }
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w.toFixed(3)}mm" height="${h.toFixed(3)}mm" viewBox="0 0 ${w.toFixed(4)} ${h.toFixed(4)}">`,
    ` <g fill="none" stroke="#000000" stroke-width="0.25">`,
    ...els,
    ` </g>`,
    `</svg>`,
    '',
  ].join('\n');
  saveBlob(`${safeName(sk.name)}.svg`, svg, 'image/svg+xml');
}

export function saveDoc() {
  const s = useCadStore.getState();
  saveBlob(`${safeName(s.doc.name)}.mscad`, JSON.stringify({ app: 'mesh-studio-cad', version: 1, doc: s.doc }, null, 1), 'application/json');
}

function pick(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.click();
  });
}

export async function openDoc() {
  const f = await pick('.mscad,.json');
  if (!f) return;
  try {
    const d = JSON.parse(await f.text()) as { app?: string; doc?: CadDoc };
    if (d.app !== 'mesh-studio-cad' || !d.doc) throw new Error('Not a Mesh Studio CAD part (.mscad).');
    useCadStore.setState({ doc: d.doc, past: [], future: [], mode: { kind: 'none' }, linkedObjectId: null });
  } catch (e) {
    useCadStore.setState({ buildError: e instanceof Error ? e.message : String(e) });
  }
}

export function newPart() {
  useCadStore.setState({ doc: newDoc(`Part ${Math.floor(Math.random() * 900) + 100}`), past: [useCadStore.getState().doc], future: [], mode: { kind: 'none' }, linkedObjectId: null, selFaces: [], selEdges: [] });
}

const base64 = (bytes: Uint8Array) => {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
};

/**
 * Adds a CAD file as a body you can keep modelling on (fillets, cuts, sketches).
 * STEP imports as an exact B-rep; STL/OBJ/3MF/IGES/BREP import as a mesh converted
 * to a solid (IGES/BREP are tessellated — the kernel WASM has no exact IGES reader).
 */
export async function importIntoCad(file?: File) {
  const f = file ?? (await pick('.step,.stp,.stl,.obj,.3mf,.iges,.igs,.brep,.brp,.STEP,.STP,.STL,.OBJ,.3MF,.IGES,.IGS,.BREP,.BRP'));
  if (!f) return;
  const ext = (f.name.toLowerCase().split('.').pop() ?? '');
  const s = useCadStore.getState();
  try {
    let data: string;
    let format: 'step' | 'stl' | 'brep';
    if (ext === 'step' || ext === 'stp') {
      data = base64(new Uint8Array(await f.arrayBuffer())); format = 'step';
    } else if (ext === 'stl') {
      data = base64(new Uint8Array(await f.arrayBuffer())); format = 'stl';
    } else if (ext === 'brep' || ext === 'brp') {
      data = base64(new Uint8Array(await f.arrayBuffer())); format = 'brep'; // exact B-rep, read by the kernel
    } else if (ext === 'iges' || ext === 'igs') {
      // Exact IGES: the full OpenCascade kernel converts IGES → STEP, which replicad reads exactly.
      // That kernel is a 66 MB file, over the website host's 25 MiB limit, so only the desktop app has it
      // (the literal env check lets the build drop the worker from the website entirely).
      if (import.meta.env.VITE_MESH_TARGET !== 'desktop') {
        useCadStore.setState({ building: false, buildError: 'Exact IGES import into CAD needs the desktop app. On the website, open the IGES file in the Model tab (as a mesh), or save it as STEP first and open that here.' });
        return;
      }
      useCadStore.setState({ building: true });
      const { igesToStep } = await import('../features/iges/igesToStep');
      const step = await igesToStep(await f.arrayBuffer());
      data = base64(new Uint8Array(step)); format = 'step';
    } else {
      // 3MF / OBJ (mesh formats) → tessellated STL on the way in
      useCadStore.setState({ building: true });
      const bytes = new Uint8Array(await f.arrayBuffer());
      const stl = await meshFileToStl(ext, bytes, ext === 'obj' ? new TextDecoder().decode(bytes) : '');
      if (!stl) { useCadStore.setState({ building: false, buildError: `Unsupported file type: .${ext}` }); return; }
      data = base64(stl); format = 'stl';
    }
    const feat: ImportFeature = { id: cid('im'), type: 'import', name: f.name, fileName: f.name, data, format, mode: 'new' };
    s.setDoc(`Import ${f.name}`, { ...s.doc, features: [...s.doc.features, feat] });
    s.aim('iso');
  } catch (e) {
    useCadStore.setState({ building: false, buildError: e instanceof Error ? e.message : `Could not import ${f.name}.` });
  }
}
