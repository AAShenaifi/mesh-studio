// Spreadsheet data (Blender's Spreadsheet editor): attribute columns of a geometry on one domain.
import { compsOf, domainSize, faceNormals, meshNormals, positionsOf, type Comp, type Domain, type Geometry } from './geometry';
import { ctxFor, evalF, readAttr, type Field } from './fields';

export interface SheetDomain { key: string; comp: Comp['kind']; domain: Domain; label: string; count: number }
export interface SheetColumn { name: string; dim: number; data: Float32Array; kind: 'float' | 'int' | 'bool' | 'vector' }

const COMP_LABEL: Record<Comp['kind'], string> = { mesh: 'Mesh', curve: 'Curve', points: 'Point Cloud', instances: 'Instances' };
const DOMAIN_LABEL: Record<Domain, string> = { point: 'Vertex', edge: 'Edge', face: 'Face', corner: 'Face Corner', spline: 'Spline', instance: 'Instance' };
const DOMAINS: Record<Comp['kind'], Domain[]> = { mesh: ['point', 'edge', 'face', 'corner'], curve: ['point', 'spline'], points: ['point'], instances: ['instance'] };

export function sheetDomains(g: Geometry): SheetDomain[] {
  const out: SheetDomain[] = [];
  for (const c of compsOf(g)) {
    for (const d of DOMAINS[c.kind]) {
      out.push({ key: `${c.kind}:${d}`, comp: c.kind, domain: d, count: domainSize(c, d), label: `${COMP_LABEL[c.kind]} · ${c.kind === 'curve' && d === 'point' ? 'Control Point' : c.kind === 'points' ? 'Point' : DOMAIN_LABEL[d]}` });
    }
  }
  return out;
}

const compOf = (g: Geometry, kind: Comp['kind']): Comp | undefined => (kind === 'mesh' ? g.mesh : kind === 'curve' ? g.curve : kind === 'points' ? g.points : g.inst);

/** Columns for one domain: position, normal (meshes), every named attribute, and the Viewer value. */
export function sheetColumns(g: Geometry, key: string, viewerValue?: Field | null): { count: number; columns: SheetColumn[] } {
  const [kind, dom] = key.split(':') as [Comp['kind'], Domain];
  const c = compOf(g, kind);
  if (!c) return { count: 0, columns: [] };
  const n = domainSize(c, dom);
  const cols: SheetColumn[] = [];
  if (dom === 'point' || dom === 'instance') cols.push({ name: 'position', dim: 3, data: positionsOf(c), kind: 'vector' });
  else if (c.kind === 'mesh' || c.kind === 'curve') cols.push({ name: 'position', dim: 3, data: readAttr(c, 'position', dom, 'vector')!, kind: 'vector' });
  if (c.kind === 'mesh') cols.push({ name: 'normal', dim: 3, data: dom === 'face' ? faceNormals(c) : dom === 'edge' ? meshNormals(c, 'edge') : meshNormals(c, dom), kind: 'vector' });
  if (c.kind === 'instances' && dom === 'instance') {
    const sc = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) sc[i * 3 + k] = Math.hypot(c.xf[i * 16 + k * 4]!, c.xf[i * 16 + k * 4 + 1]!, c.xf[i * 16 + k * 4 + 2]!);
    cols.push({ name: 'scale', dim: 3, data: sc, kind: 'vector' });
  }
  for (const [name, a] of c.attrs) {
    if (name.startsWith('.') || a.domain !== dom) continue;
    const dim = a.type === 'vector' ? 3 : a.type === 'float2' ? 2 : 1;
    cols.push({ name, dim, data: a.data, kind: a.type === 'float2' ? 'vector' : a.type });
  }
  if (viewerValue) {
    const v = evalF(viewerValue, ctxFor(c, dom));
    cols.push({ name: 'Viewer', dim: viewerValue.t === 'vector' ? 3 : 1, data: v, kind: viewerValue.t });
  }
  return { count: n, columns: cols };
}

export const fmtCell = (c: SheetColumn, i: number) => {
  if (c.dim === 1) {
    const v = c.data[i] ?? 0;
    return c.kind === 'bool' ? (v ? 'true' : 'false') : c.kind === 'int' ? String(Math.round(v)) : v.toFixed(3);
  }
  return Array.from({ length: c.dim }, (_, k) => (c.data[i * c.dim + k] ?? 0).toFixed(3)).join('  ');
};
