// Add-ons shipped with Mesh Studio. Each is plain JavaScript using the Studio API (`api`), the same
// way user add-ons are written, so they double as examples.

const GEAR = `// @name Extra Objects: Spur Gear
// @description Parametric spur gear (involute teeth) with a centre hole
// @category Add Mesh
// @version 1.0
// @author Mesh Studio
api.addOperator({
  id: 'gear', label: 'Gear', menu: 'Add',
  params: [
    { key: 'teeth', label: 'Teeth', type: 'int', default: 20, min: 6, max: 200 },
    { key: 'module', label: 'Module (mm)', type: 'number', default: 2, min: 0.2, max: 20, step: 0.1 },
    { key: 'thickness', label: 'Thickness (mm)', type: 'number', default: 6, min: 0.5, max: 200 },
    { key: 'pressure', label: 'Pressure angle (°)', type: 'number', default: 20, min: 14.5, max: 30 },
    { key: 'bore', label: 'Bore diameter (mm)', type: 'number', default: 5, min: 0, max: 200 },
  ],
  run(v, api) {
    const z = Math.round(v.teeth), m = v.module, pa = v.pressure * Math.PI / 180;
    const rp = m * z / 2, rb = rp * Math.cos(pa), ra = rp + m, rf = Math.max(rp - 1.25 * m, 0.5);
    const inv = (a) => Math.tan(a) - a;
    const half = Math.PI / (2 * z) + inv(pa); // half tooth angle at the base circle
    const pts = [];
    const N = 8; // points per flank
    for (let t = 0; t < z; t++) {
      const c = t * 2 * Math.PI / z;
      const flank = [];
      for (let i = 0; i <= N; i++) {
        const r = Math.max(rb, rf) + (ra - Math.max(rb, rf)) * i / N;
        const a = Math.acos(Math.min(1, rb / r));
        flank.push([r, Math.max(0.004, half - inv(a))]);
      }
      // root, left flank up, tip, right flank down
      pts.push([rf, c - half - 0.5 * Math.PI / z * 0.6]);
      for (const [r, a] of flank) pts.push([r, c - a]);
      for (const [r, a] of flank.slice().reverse()) pts.push([r, c + a]);
      pts.push([rf, c + half + 0.5 * Math.PI / z * 0.6]);
    }
    const n = pts.length, h = v.thickness / 2, bore = Math.min(v.bore / 2, rf * 0.9);
    const verts = [], faces = [];
    for (const [r, a] of pts) verts.push([r * Math.cos(a), r * Math.sin(a), -h]);
    for (const [r, a] of pts) verts.push([r * Math.cos(a), r * Math.sin(a), h]);
    for (let i = 0; i < n; i++) { const j = (i + 1) % n; faces.push([i, j, n + j, n + i]); }
    if (bore > 0.01) {
      const b0 = verts.length;
      for (const [, a] of pts) verts.push([bore * Math.cos(a), bore * Math.sin(a), -h]);
      for (const [, a] of pts) verts.push([bore * Math.cos(a), bore * Math.sin(a), h]);
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        faces.push([n + i, n + j, b0 + n + j, b0 + n + i]); // top ring
        faces.push([j, i, b0 + i, b0 + j]);                 // bottom ring
        faces.push([b0 + j, b0 + i, b0 + n + i, b0 + n + j]); // bore wall
      }
    } else {
      faces.push(Array.from({ length: n }, (_, i) => n + i));
      faces.push(Array.from({ length: n }, (_, i) => n - 1 - i));
    }
    const c = api.scene.cursor();
    api.objects.add('Gear', api.mesh.make(verts, faces), { position: [c[0], c[1], c[2] + h] });
  },
});`;

const SPRING = `// @name Extra Objects: Spring / Coil
// @description Helical spring made of a round wire, with closed ends
// @category Add Mesh
// @version 1.0
// @author Mesh Studio
api.addOperator({
  id: 'spring', label: 'Spring', menu: 'Add',
  params: [
    { key: 'turns', label: 'Turns', type: 'number', default: 6, min: 0.5, max: 200 },
    { key: 'radius', label: 'Coil radius (mm)', type: 'number', default: 10, min: 0.5, max: 1000 },
    { key: 'wire', label: 'Wire radius (mm)', type: 'number', default: 1.2, min: 0.05, max: 100 },
    { key: 'pitch', label: 'Pitch (mm per turn)', type: 'number', default: 5, min: 0, max: 1000 },
    { key: 'segments', label: 'Segments per turn', type: 'int', default: 32, min: 6, max: 256 },
  ],
  run(v, api) {
    const steps = Math.max(2, Math.round(v.turns * v.segments)), ring = 12;
    const verts = [], faces = [];
    for (let s = 0; s <= steps; s++) {
      const t = s / steps * v.turns * 2 * Math.PI;
      const cx = Math.cos(t) * v.radius, cy = Math.sin(t) * v.radius, cz = v.pitch * t / (2 * Math.PI);
      // frame: radial, up-ish binormal
      const rx = Math.cos(t), ry = Math.sin(t);
      for (let k = 0; k < ring; k++) {
        const a = k / ring * 2 * Math.PI;
        const ca = Math.cos(a) * v.wire, sa = Math.sin(a) * v.wire;
        verts.push([cx + rx * ca, cy + ry * ca, cz + sa]);
      }
    }
    for (let s = 0; s < steps; s++) for (let k = 0; k < ring; k++) {
      const a = s * ring + k, b = s * ring + (k + 1) % ring, c = (s + 1) * ring + (k + 1) % ring, d = (s + 1) * ring + k;
      faces.push([a, d, c, b]);
    }
    faces.push(Array.from({ length: ring }, (_, k) => k));
    faces.push(Array.from({ length: ring }, (_, k) => steps * ring + ring - 1 - k));
    let mesh = api.mesh.make(verts, faces);
    // make sure faces point outwards
    mesh = api.mesh.ops.recalcNormals(mesh, new Set(Array.from({ length: faces.length }, (_, i) => i))).mesh;
    const c = api.scene.cursor();
    api.objects.add('Spring', mesh, { position: [c[0], c[1], c[2] + v.wire], smooth: true });
  },
});`;

const ROCK = `// @name Extra Objects: Rock Generator
// @description Random rocks and pebbles from noise (seeded)
// @category Add Mesh
// @version 1.0
// @author Mesh Studio
api.addOperator({
  id: 'rock', label: 'Rock', menu: 'Add',
  params: [
    { key: 'size', label: 'Size (mm)', type: 'number', default: 20, min: 1, max: 2000 },
    { key: 'roughness', label: 'Roughness', type: 'number', default: 0.35, min: 0, max: 1, step: 0.05 },
    { key: 'flatten', label: 'Flat base', type: 'number', default: 0.3, min: 0, max: 0.9, step: 0.05 },
    { key: 'seed', label: 'Seed', type: 'int', default: 1, min: 0, max: 99999 },
    { key: 'detail', label: 'Detail', type: 'int', default: 4, min: 2, max: 6 },
  ],
  run(v, api) {
    const n = api.util.noise3(v.seed + 7), rnd = api.util.random(v.seed + 1);
    const sx = 0.7 + rnd() * 0.6, sy = 0.7 + rnd() * 0.6, sz = 0.5 + rnd() * 0.5;
    let mesh = api.mesh.primitive('icosphere', { radius: v.size / 2, subdivisions: v.detail });
    const f = 2.2 / v.size;
    mesh = api.mesh.transform(mesh, (x, y, z) => {
      let d = 0, amp = 1, fx = x * f, fy = y * f, fz = z * f;
      for (let o = 0; o < 4; o++) { d += n(fx + 11, fy, fz) * amp; amp *= 0.5; fx *= 2.1; fy *= 2.1; fz *= 2.1; }
      const k = 1 + d * v.roughness;
      let px = x * k * sx, py = y * k * sy, pz = z * k * sz;
      const cut = -v.size / 2 * sz * (1 - v.flatten);
      if (pz < cut) pz = cut + (pz - cut) * 0.08;
      return [px, py, pz];
    });
    const c = api.scene.cursor();
    let minZ = Infinity;
    for (let i = 2; i < mesh.v.length; i += 3) minZ = Math.min(minZ, mesh.v[i]);
    const mat = api.materials.add({ name: 'Rock', color: '#8a837a', roughness: 0.9 });
    api.objects.add('Rock', mesh, { position: [c[0], c[1], c[2] - minZ], smooth: true, material: mat });
  },
});`;

const CIRCULAR = `// @name Object: Circular Array
// @description Copies the selected objects around the 3D cursor (like an array around a centre)
// @category Object
// @version 1.0
// @author Mesh Studio
api.addOperator({
  id: 'circ', label: 'Circular array (copies around the cursor)', menu: 'Object',
  params: [
    { key: 'count', label: 'Count (total)', type: 'int', default: 8, min: 2, max: 500 },
    { key: 'angle', label: 'Total angle (°)', type: 'number', default: 360, min: 1, max: 360 },
    { key: 'rotate', label: 'Rotate copies', type: 'bool', default: true },
  ],
  run(v, api) {
    const sel = api.objects.selected();
    if (!sel.length) throw new Error('Select an object first.');
    const c = api.scene.cursor();
    const full = Math.abs(v.angle - 360) < 1e-6;
    const step = v.angle * Math.PI / 180 / (full ? v.count : v.count - 1);
    for (const id of sel) {
      const o = api.objects.get(id);
      const dx = o.position[0] - c[0], dy = o.position[1] - c[1];
      for (let i = 1; i < v.count; i++) {
        const a = step * i, ca = Math.cos(a), sa = Math.sin(a);
        api.objects.duplicate(id, {
          position: [c[0] + dx * ca - dy * sa, c[1] + dx * sa + dy * ca, o.position[2]],
          rotation: v.rotate ? [o.rotation[0], o.rotation[1], o.rotation[2] + a] : o.rotation,
        });
      }
    }
  },
});`;

const SCATTER = `// @name Object: Scatter on Surface
// @description Scatters copies of the selected object over the active object's surface
// @category Object
// @version 1.0
// @author Mesh Studio
api.addOperator({
  id: 'scatter', label: 'Scatter selected over the active object', menu: 'Object',
  params: [
    { key: 'count', label: 'Count', type: 'int', default: 30, min: 1, max: 5000 },
    { key: 'seed', label: 'Seed', type: 'int', default: 1, min: 0, max: 99999 },
    { key: 'scaleMin', label: 'Scale min', type: 'number', default: 0.6, min: 0.01, max: 10 },
    { key: 'scaleMax', label: 'Scale max', type: 'number', default: 1.2, min: 0.01, max: 10 },
    { key: 'upOnly', label: 'Only upward-facing faces', type: 'bool', default: true },
  ],
  run(v, api) {
    const target = api.objects.active();
    const src = api.objects.selected().find((id) => id !== target);
    if (!target || !src) throw new Error('Select the object to copy, then Shift-click the surface object last (it becomes active).');
    const t = api.objects.get(target), M = api.util.matrixOf(target), m = t.mesh;
    const rnd = api.util.random(v.seed);
    // triangles with world areas (area-weighted sampling)
    const tris = [], areas = [];
    let total = 0;
    for (let f = 0; f < m.fo.length - 1; f++) {
      const s = m.fo[f], e = m.fo[f + 1];
      for (let k = s + 1; k < e - 1; k++) {
        const P = [m.fv[s], m.fv[k], m.fv[k + 1]].map((i) => api.util.apply(M, [m.v[i * 3], m.v[i * 3 + 1], m.v[i * 3 + 2]]));
        const u = [P[1][0] - P[0][0], P[1][1] - P[0][1], P[1][2] - P[0][2]], w = [P[2][0] - P[0][0], P[2][1] - P[0][1], P[2][2] - P[0][2]];
        const nx = u[1] * w[2] - u[2] * w[1], ny = u[2] * w[0] - u[0] * w[2], nz = u[0] * w[1] - u[1] * w[0];
        const a = Math.hypot(nx, ny, nz) / 2;
        if (v.upOnly && nz / (2 * a || 1) < 0.3) continue;
        tris.push(P); total += a; areas.push(total);
      }
    }
    if (!tris.length) throw new Error('No suitable faces on the active object.');
    for (let i = 0; i < v.count; i++) {
      const r = rnd() * total;
      let lo = 0, hi = areas.length - 1;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (areas[mid] < r) lo = mid + 1; else hi = mid; }
      const [A, B, C] = tris[lo];
      let a = rnd(), b = rnd();
      if (a + b > 1) { a = 1 - a; b = 1 - b; }
      const p = [0, 1, 2].map((k) => A[k] + (B[k] - A[k]) * a + (C[k] - A[k]) * b);
      const s = v.scaleMin + (v.scaleMax - v.scaleMin) * rnd();
      api.objects.duplicate(src, { position: p, rotation: [0, 0, rnd() * Math.PI * 2], scale: [s, s, s] });
    }
  },
});`;

const STAIRS = `// @name Extra Objects: Spiral Staircase
// @description Spiral stairs around a centre post
// @category Add Mesh
// @version 1.0
// @author Mesh Studio
api.addOperator({
  id: 'stairs', label: 'Spiral staircase', menu: 'Add',
  params: [
    { key: 'steps', label: 'Steps', type: 'int', default: 16, min: 2, max: 200 },
    { key: 'rise', label: 'Rise per step (mm)', type: 'number', default: 4, min: 0.1, max: 500 },
    { key: 'turn', label: 'Turn per step (°)', type: 'number', default: 22.5, min: 1, max: 90 },
    { key: 'width', label: 'Step width (mm)', type: 'number', default: 30, min: 1, max: 2000 },
    { key: 'post', label: 'Post radius (mm)', type: 'number', default: 4, min: 0.5, max: 500 },
  ],
  run(v, api) {
    const parts = [];
    const r0 = v.post, r1 = v.post + v.width, a = v.turn * Math.PI / 180;
    for (let i = 0; i < v.steps; i++) {
      const a0 = i * a, a1 = a0 + a * 1.05, z0 = i * v.rise, z1 = z0 + v.rise * 0.5;
      const P = (r, ang, z) => [r * Math.cos(ang), r * Math.sin(ang), z];
      const verts = [P(r0, a0, z0), P(r1, a0, z0), P(r1, a1, z0), P(r0, a1, z0), P(r0, a0, z1), P(r1, a0, z1), P(r1, a1, z1), P(r0, a1, z1)];
      parts.push(api.mesh.make(verts, [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]]));
    }
    const post = api.mesh.transform(api.mesh.primitive('cylinder', { radius: r0 * 1.02, depth: v.steps * v.rise + v.rise, segments: 24 }), (x, y, z) => [x, y, z + (v.steps * v.rise + v.rise) / 2]);
    parts.push(post);
    const c = api.scene.cursor();
    api.objects.add('Spiral staircase', api.mesh.join(parts), { position: c });
  },
});`;

export const SAMPLE_SCRIPT = `// Mesh Studio script: runs once with the Studio API as \`api\`.
// Example: a ring of 12 cubes around the 3D cursor, each a bit taller.
const c = api.scene.cursor();
for (let i = 0; i < 12; i++) {
  const a = i / 12 * Math.PI * 2;
  const cube = api.mesh.primitive('cube', { size: 6 });
  const id = api.objects.add('Block', cube, { position: [c[0] + Math.cos(a) * 40, c[1] + Math.sin(a) * 40, c[2] + 3], scale: [1, 1, 1 + i * 0.25] });
  api.anim.key(id, 'rotation.2', 1, 0);
  api.anim.key(id, 'rotation.2', 120, Math.PI * 2, 'linear');
}
api.ui.message('Added 12 spinning blocks');
`;

export const BUILTIN_ADDONS: Array<{ id: string; source: string }> = [
  { id: 'builtin-gear', source: GEAR },
  { id: 'builtin-spring', source: SPRING },
  { id: 'builtin-rock', source: ROCK },
  { id: 'builtin-stairs', source: STAIRS },
  { id: 'builtin-circular-array', source: CIRCULAR },
  { id: 'builtin-scatter', source: SCATTER },
];
