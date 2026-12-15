import type { ScriptParam } from './featuresExtra';

export interface ScriptExample {
  id: string;
  name: string;
  params: ScriptParam[];
  code: string;
}

export const SCRIPT_EXAMPLES: ScriptExample[] = [
  {
    id: 'gear',
    name: 'Spur gear (involute)',
    params: [
      { name: 'teeth', expr: '20' },
      { name: 'module', expr: '2' },
      { name: 'thickness', expr: '8' },
      { name: 'bore', expr: '6' },
      { name: 'pressure', expr: '20' },
    ],
    code: `// Involute spur gear on the XY plane.
// Inputs (p.*): teeth, module, thickness, bore, pressure (angle, degrees).
const z = Math.max(6, Math.round(p.teeth));
const m = p.module, pa = p.pressure * api.deg;
const rp = (m * z) / 2;            // pitch radius
const ra = rp + m;                 // tip
const rf = Math.max(rp - 1.25 * m, 0.5); // root
const rb = rp * Math.cos(pa);      // base circle
const inv = (a) => Math.tan(a) - a;
// half the tooth angle at radius r
const psi = (r) => Math.PI / (2 * z) + inv(pa) - inv(Math.acos(Math.min(1, rb / r)));
const r0 = Math.max(rb, rf);
const N = 10;
const pts = [];
for (let i = 0; i < z; i++) {
  const c = (2 * Math.PI * i) / z;
  const at = (r, a) => [r * Math.cos(a), r * Math.sin(a)];
  pts.push(at(rf, c - psi(r0)));
  for (let k = 0; k <= N; k++) { const r = r0 + ((ra - r0) * k) / N; pts.push(at(r, c - psi(r))); }
  for (let k = N; k >= 0; k--) { const r = r0 + ((ra - r0) * k) / N; pts.push(at(r, c + psi(r))); }
  pts.push(at(rf, c + psi(r0)));
}
let pen = api.draw(pts[0]);
for (const q of pts.slice(1)) pen = pen.lineTo(q);
let gear = pen.close();
if (p.bore > 0) gear = gear.cut(api.drawCircle(p.bore / 2));
return gear.sketchOnPlane('XY').extrude(p.thickness);
`,
  },
  {
    id: 'honeycomb',
    name: 'Honeycomb panel',
    params: [
      { name: 'width', expr: '80' },
      { name: 'height', expr: '50' },
      { name: 'thickness', expr: '3' },
      { name: 'cell', expr: '8' },
      { name: 'wall', expr: '1.6' },
      { name: 'margin', expr: '4' },
    ],
    code: `// Plate with a staggered grid of hexagonal cells.
// Inputs: width, height, thickness, cell (flat-to-flat), wall, margin.
const { width: W, height: H, thickness: T, cell: s, wall: w, margin: mg } = p;
const plate = api.drawRoundedRectangle(W, H, Math.min(4, W / 10, H / 10)).sketchOnPlane('XY').extrude(T);
const R = s / Math.sqrt(3);          // hexagon corner radius
const pitch = s + w;
const dy = (pitch * Math.sqrt(3)) / 2;
const holes = [];
const rows = Math.floor((H / 2 - mg - R) / dy);
for (let j = -rows; j <= rows; j++) {
  const shift = Math.abs(j) % 2 ? pitch / 2 : 0;
  const cols = Math.ceil(W / pitch) + 1;
  for (let i = -cols; i <= cols; i++) {
    const x = i * pitch + shift, y = j * dy;
    if (Math.abs(x) + s / 2 > W / 2 - mg || Math.abs(y) + R > H / 2 - mg) continue;
    holes.push(api.drawPolysides(R, 6).rotate(30).translate(x, y).sketchOnPlane('XY', -1).extrude(T + 2));
  }
}
if (holes.length > 600) throw new Error('Too many cells: make them bigger.');
return holes.length ? plate.cut(api.makeCompound(holes)) : plate;
`,
  },
  {
    id: 'gridfinity',
    name: 'Gridfinity bin',
    params: [
      { name: 'unitsX', expr: '2' },
      { name: 'unitsY', expr: '1' },
      { name: 'heightUnits', expr: '3' },
      { name: 'wall', expr: '1.2' },
    ],
    code: `// Gridfinity-style bin: 42 mm grid, 7 mm height units, stepped feet and a stacking lip.
// Inputs: unitsX, unitsY, heightUnits, wall.
const nx = Math.max(1, Math.round(p.unitsX)), ny = Math.max(1, Math.round(p.unitsY));
const hu = Math.max(2, Math.round(p.heightUnits));
const G = 42, W = nx * G - 0.5, D = ny * G - 0.5, Rc = 3.75;
const H = hu * 7;
const rr = (w, d, r) => api.drawRoundedRectangle(w, d, r);
// one stepped foot per grid cell: 0.8 at 45°, 1.8 straight, 2.15 at 45°
const foot = (cx, cy) => {
  const s0 = rr(41.5 - 5.9, 41.5 - 5.9, 0.8).sketchOnPlane('XY', 0);
  const s1 = rr(41.5 - 4.3, 41.5 - 4.3, 1.6).sketchOnPlane('XY', 0.8);
  const s2 = rr(41.5 - 4.3, 41.5 - 4.3, 1.6).sketchOnPlane('XY', 2.6);
  const s3 = rr(41.5, 41.5, Rc).sketchOnPlane('XY', 4.75);
  return s0.loftWith([s1, s2, s3], { ruled: true }).translate(cx, cy, 0);
};
const feet = [];
for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) feet.push(foot((i - (nx - 1) / 2) * G, (j - (ny - 1) / 2) * G));
// the box, open at the top
let box = rr(W, D, Rc).sketchOnPlane('XY', 4.75).extrude(H - 4.75);
box = box.shell(p.wall, (f) => f.inPlane('XY', H));
// stacking lip: a ring with a sloped inside
const lipOuter = rr(W, D, Rc).sketchOnPlane('XY', H).extrude(4.4);
const lipInner = rr(W - 5.2, D - 5.2, Math.max(0.5, Rc - 2.6)).sketchOnPlane('XY', H - 0.01)
  .loftWith(rr(W - 1.4, D - 1.4, Math.max(0.5, Rc - 0.7)).sketchOnPlane('XY', H + 4.41), { ruled: true });
const lip = lipOuter.cut(lipInner);
return api.fuseAll([box, lip, ...feet]);
`,
  },
];
