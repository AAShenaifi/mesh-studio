// Geometry Nodes modifier panel (tree picker + exposed inputs) and the viewport overlay that draws
// point clouds, curves and the active Viewer node's geometry.
import { useEffect, useMemo } from 'react';
import { BufferGeometry, Float32BufferAttribute } from 'three';
import { objectMatrix, updateModifier, useStudio } from '../store';
import type { Modifier } from '../mesh/modifiers';
import type { StudioObject } from '../types';
import { openTree, setModifierTree, useGeoUI } from './actions';
import { geoRecord, geoRecordsOf, treesOf, useGeoRecords } from './modifier';
import { realize, nSplines, mtopo, nEdgesG, type Geometry } from './geometry';
import { SOCK_COLOR } from './GeoEditor';

export function GeoModifierPanel({ o, m }: { o: StudioObject; m: Modifier }) {
  const doc = useStudio((s) => s.doc);
  useGeoRecords((s) => s.v);
  const trees = treesOf(doc);
  const tree = trees.find((t) => t.id === m.params.tree);
  const rec = geoRecord(o.id, m.id);
  const others = doc.objects.filter((x) => x.id !== o.id);
  const set = (k: string, v: number | boolean | string) => updateModifier(o.id, m.id, { params: { [k]: v } });
  return (
    <div className="flex flex-col gap-1 py-1 text-[12px]" data-testid="gn-modifier">
      <div className="flex items-center gap-1">
        <select value={tree?.id ?? ''} data-testid="gn-mod-tree" onChange={(e) => setModifierTree(o.id, m.id, e.target.value || 'new')} className="min-w-0 flex-1 rounded border border-line bg-surface-2 px-1 py-0.5 text-[12px]">
          {!tree && <option value="">— pick a node tree —</option>}
          {trees.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          <option value="new">+ New</option>
        </select>
        <button type="button" data-testid="gn-mod-edit" className="rounded border border-line px-1.5 py-0.5 text-[11.5px] font-bold text-accent-hi hover:bg-surface-3" onClick={() => { if (tree) openTree(tree.id); else setModifierTree(o.id, m.id, 'new'); }}>{tree ? 'Edit' : 'New'}</button>
      </div>
      {tree?.inputs.filter((i) => i.type !== 'geometry').map((i) => {
        const k = `in_${i.id}`;
        const v = m.params[k];
        const def = i.def;
        return (
          <label key={i.id} className="flex items-center gap-2" data-gn-mod-input={i.name}>
            <span className="min-w-0 flex-1 truncate text-muted">{i.name}</span>
            {(i.type === 'float' || i.type === 'int') && (
              <input type="number" step={i.type === 'int' ? 1 : 0.1} min={i.min} max={i.max} value={typeof v === 'number' ? v : typeof def === 'number' ? def : 0} data-testid={`gn-in-${i.name}`}
                onChange={(e) => { let x = Number(e.target.value); if (i.type === 'int') x = Math.round(x); if (i.min !== undefined) x = Math.max(i.min, x); if (i.max !== undefined) x = Math.min(i.max, x); set(k, x); }}
                className="w-[84px] rounded border border-line bg-surface-2 px-1 text-[12px]" />
            )}
            {i.type === 'bool' && <input type="checkbox" checked={v !== undefined ? !!v : !!def} data-testid={`gn-in-${i.name}`} onChange={(e) => set(k, e.target.checked)} />}
            {i.type === 'vector' && (
              <span className="flex gap-0.5">
                {[0, 1, 2].map((c) => {
                  const d = Array.isArray(def) && typeof def[c] === 'number' ? (def[c] as number) : 0;
                  const cur = m.params[`${k}_${c}`];
                  return <input key={c} type="number" step={0.1} value={typeof cur === 'number' ? cur : d} data-testid={`gn-in-${i.name}-${c}`} onChange={(e) => set(`${k}_${c}`, Number(e.target.value))} className="w-[50px] rounded border border-line bg-surface-2 px-0.5 text-[11.5px]" />;
                })}
              </span>
            )}
            {(i.type === 'string') && <input type="text" value={typeof v === 'string' ? v : typeof def === 'string' ? def : ''} data-testid={`gn-in-${i.name}`} onChange={(e) => set(k, e.target.value)} className="w-[110px] rounded border border-line bg-surface-2 px-1 text-[12px]" />}
            {i.type === 'object' && (
              <select value={typeof v === 'string' ? v : ''} data-testid={`gn-in-${i.name}`} onChange={(e) => set(k, e.target.value)} className="w-[120px] rounded border border-line bg-surface-2 px-0.5 text-[12px]">
                <option value="">—</option>
                {others.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
              </select>
            )}
          </label>
        );
      })}
      {rec && rec.errors.size > 0 && <p className="m-0 text-[11px] text-err" data-testid="gn-mod-error">{[...rec.errors.values()][0]}</p>}
      {rec && <p className="m-0 text-[11px] text-faint">Evaluated in {rec.ms.toFixed(1)} ms</p>}
    </div>
  );
}

function linesOf(g: Geometry, meshWire: boolean): { lines: Float32Array; points: Float32Array } {
  const r = realize(g);
  const lines: number[] = [];
  const pts: number[] = [];
  if (r.curve) {
    const c = r.curve;
    for (let s = 0; s < nSplines(c); s++) {
      const a = c.offsets[s]!, b = c.offsets[s + 1]!;
      const seg = (i: number, j: number) => lines.push(c.pos[i * 3]!, c.pos[i * 3 + 1]!, c.pos[i * 3 + 2]!, c.pos[j * 3]!, c.pos[j * 3 + 1]!, c.pos[j * 3 + 2]!);
      for (let i = a; i + 1 < b; i++) seg(i, i + 1);
      if (c.cyclic[s] && b - a > 2) seg(b - 1, a);
    }
  }
  if (r.mesh) {
    const m = r.mesh;
    const t = mtopo(m);
    for (let e = 0; e < nEdgesG(m); e++) {
      const loose = t.eco[e] === t.eco[e + 1];
      if (!meshWire && !loose) continue;
      const i = m.edges[e * 2]!, j = m.edges[e * 2 + 1]!;
      lines.push(m.pos[i * 3]!, m.pos[i * 3 + 1]!, m.pos[i * 3 + 2]!, m.pos[j * 3]!, m.pos[j * 3 + 1]!, m.pos[j * 3 + 2]!);
    }
    // loose vertices
    const used = new Uint8Array(m.pos.length / 3);
    for (let k = 0; k < m.edges.length; k++) used[m.edges[k]!] = 1;
    for (let v = 0; v < used.length; v++) if (!used[v]) pts.push(m.pos[v * 3]!, m.pos[v * 3 + 1]!, m.pos[v * 3 + 2]!);
  }
  if (r.points) pts.push(...r.points.pos);
  return { lines: Float32Array.from(lines), points: Float32Array.from(pts) };
}

function GeoLines({ geo, color, wire, matrix }: { geo: Geometry; color: string; wire: boolean; matrix: import('three').Matrix4 }) {
  const { lg, pg } = useMemo(() => {
    const d = linesOf(geo, wire);
    const lg = d.lines.length ? new BufferGeometry() : null;
    lg?.setAttribute('position', new Float32BufferAttribute(d.lines, 3));
    const pg = d.points.length ? new BufferGeometry() : null;
    pg?.setAttribute('position', new Float32BufferAttribute(d.points, 3));
    return { lg, pg };
  }, [geo, wire]);
  useEffect(() => () => { lg?.dispose(); pg?.dispose(); }, [lg, pg]);
  return (
    <group matrixAutoUpdate={false} matrix={matrix}>
      {lg && <lineSegments geometry={lg} renderOrder={3}><lineBasicMaterial color={color} depthTest={false} transparent opacity={0.9} /></lineSegments>}
      {pg && <points geometry={pg} renderOrder={3}><pointsMaterial color={color} size={5} sizeAttenuation={false} depthTest={false} transparent /></points>}
    </group>
  );
}

/** Points / curves of Geometry Nodes results and the active Viewer geometry, drawn in the viewport. */
export function GeoOverlay() {
  useGeoRecords((s) => s.v);
  const objects = useStudio((s) => s.doc.objects);
  const open = useGeoUI((s) => s.open);
  const out: React.ReactNode[] = [];
  for (const o of objects) {
    if (!o.visible || !o.modifiers.some((m) => m.type === 'geonodes' && m.show)) continue;
    const M = objectMatrix(o);
    for (const r of geoRecordsOf(o.id)) {
      if (!o.modifiers.some((m) => m.id === r.modId && m.show)) continue;
      if (r.last) out.push(<GeoLines key={`${r.modId}:o`} geo={r.output} color={SOCK_COLOR.geometry} wire={false} matrix={M} />);
      if (r.viewer && open) out.push(<GeoLines key={`${r.modId}:v`} geo={r.viewer.geo} color="#ffb35c" wire matrix={M} />);
    }
  }
  return <>{out}</>;
}
