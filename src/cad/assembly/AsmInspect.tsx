// Section view and surface analysis of a whole assembly, as the parts stand right now.
import { useEffect, useMemo } from 'react';
import { create } from 'zustand';
import { BufferGeometry, Color, DoubleSide, Float32BufferAttribute, Quaternion, Vector3, type Plane, type WebGLProgramParametersWithUniforms } from 'three';
import { SwitchInput } from '../../ui/primitives';
import { Ico } from '../../ui/Ico';
import { analysisAreas, sectionCut, sectionFrame, sectionPlane, sectionRange } from '../inspect';
import { hatchTexture } from '../ui/Inspect';
import { AxisSelect } from '../ui/FeatureEditor';
import { useAsm } from './store';
import type { BodyMesh, Vec3 } from '../types';

type Kind = 'none' | 'draft' | 'overhang' | 'zebra';
interface S { section: boolean; plane: 'XY' | 'XZ' | 'YZ'; offset: number; flip: boolean; analysis: Kind; pull: Vec3; draft: number; overhang: number; stripes: number; whole: string[] }
export const useAsmInspect = create<S>()(() => ({ section: false, plane: 'XZ', offset: 0, flip: false, analysis: 'none', pull: [0, 0, 1], draft: 2, overhang: 45, stripes: 12, whole: [] }));
const set = (p: Partial<S>) => useAsmInspect.setState(p);

export interface Posed { poses: Record<string, { pos: Vec3 | [number, number, number]; q: [number, number, number, number] }>; shift: Record<string, Vector3> }
export interface WorldBody { inst: string; name: string; body: BodyMesh }

/** Every visible body where it stands (mates, motion and exploded view included). */
export function useWorldBodies(solved: Posed, on: boolean): WorldBody[] {
  const asm = useAsm((s) => s.asm);
  const builds = useAsm((s) => s.builds);
  return useMemo(() => {
    if (!on) return [];
    const out: WorldBody[] = [], v = new Vector3(), q = new Quaternion();
    for (const i of asm.instances) {
      const p = solved.poses[i.id], sh = solved.shift[i.id];
      if (!p || i.hidden) continue;
      q.set(...p.q);
      for (const b of builds[i.partId]?.bodies ?? []) {
        const vertices = new Float32Array(b.vertices.length), normals = new Float32Array(b.normals.length);
        const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
        for (let k = 0; k < vertices.length; k += 3) {
          v.set(b.vertices[k]!, b.vertices[k + 1]!, b.vertices[k + 2]!).applyQuaternion(q);
          const x: Vec3 = [v.x + p.pos[0] + (sh?.x ?? 0), v.y + p.pos[1] + (sh?.y ?? 0), v.z + p.pos[2] + (sh?.z ?? 0)];
          for (let c = 0; c < 3; c++) { vertices[k + c] = x[c]!; lo[c] = Math.min(lo[c]!, x[c]!); hi[c] = Math.max(hi[c]!, x[c]!); }
          v.set(b.normals[k]!, b.normals[k + 1]!, b.normals[k + 2]!).applyQuaternion(q);
          normals[k] = v.x; normals[k + 1] = v.y; normals[k + 2] = v.z;
        }
        out.push({ inst: i.id, name: i.name, body: { ...b, vertices, normals, bbox: [lo, hi] } });
      }
    }
    return out;
  }, [asm.instances, builds, solved, on]);
}

/** Clipping plane for a part (none when the part is left whole). */
export function useAsmClip(inst: string): Plane[] {
  const { section, plane, offset, flip, whole } = useAsmInspect();
  const skip = whole.includes(inst);
  return useMemo(() => (section && !skip ? [sectionPlane({ plane, face: null, offset, flip })] : []), [section, skip, plane, offset, flip]);
}

const COL = { good: '#4fbf74', bad: '#ef5b5b', other: '#5a8dee', flat: '#8e8a99' };
const uniforms = {
  aPull: { value: new Vector3(0, 0, 1) }, aLimit: { value: 0 }, aBed: { value: 0 }, aStripes: { value: 12 },
  aGood: { value: new Color(COL.good) }, aBad: { value: new Color(COL.bad) }, aOther: { value: new Color(COL.other) }, aFlat: { value: new Color(COL.flat) },
};
const BODY: Record<string, string> = {
  draft: 'float a = degrees(asin(clamp(dot(normalize(vAN), aPull), -1.0, 1.0))); diffuseColor.rgb = a >= aLimit - 0.01 ? aGood : a <= -aLimit + 0.01 ? aOther : aBad;',
  overhang: 'float a = -degrees(asin(clamp(dot(normalize(vAN), aPull), -1.0, 1.0))); diffuseColor.rgb = a <= aLimit + 0.01 ? aGood : vAP.z < aBed + 0.02 ? aFlat : aBad;',
  zebra: 'vec3 rz = reflect(normalize(vViewPosition) * -1.0, normal); float w = rz.y * aStripes; diffuseColor.rgb = vec3(mix(0.03, 1.0, smoothstep(0.5 - fwidth(w), 0.5 + fwidth(w), abs(fract(w) * 2.0 - 1.0))));',
};
export const asmCompile = (kind: Kind) => (sh: WebGLProgramParametersWithUniforms) => {
  Object.assign(sh.uniforms, uniforms);
  sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vAN; varying vec3 vAP;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvAN = mat3(modelMatrix) * normal; vAP = (modelMatrix * vec4(position, 1.0)).xyz;');
  sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vAN; varying vec3 vAP; uniform vec3 aPull, aGood, aBad, aOther, aFlat; uniform float aLimit, aBed, aStripes;').replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>\n{ ${BODY[kind] ?? ''} }`);
};

/** Cut faces, one colour of hatching per part, and the numbers the shader needs. */
export function AsmSectionCaps({ solved }: { solved: Posed }) {
  const s = useAsmInspect();
  const bodies = useWorldBodies(solved, s.section || s.analysis === 'overhang');
  uniforms.aPull.value.set(...(s.analysis === 'overhang' ? ([0, 0, 1] as Vec3) : s.pull)).normalize();
  uniforms.aLimit.value = s.analysis === 'overhang' ? s.overhang : s.draft;
  uniforms.aStripes.value = s.stripes;
  uniforms.aBed.value = bodies.reduce((a, b) => Math.min(a, b.body.bbox[0][2]), Infinity);
  const geos = useMemo(() => {
    if (!s.section) return [];
    const { n, base } = sectionFrame({ plane: s.plane, face: null, flip: false });
    const d = Math.max(10, ...bodies.map((b) => Math.hypot(b.body.bbox[1][0] - b.body.bbox[0][0], b.body.bbox[1][1] - b.body.bbox[0][1], b.body.bbox[1][2] - b.body.bbox[0][2])));
    const ids = [...new Set(bodies.map((b) => b.inst))];
    return bodies.filter((b) => !s.whole.includes(b.inst)).map((b) => {
      const c = sectionCut(b.body, n, base + s.offset);
      const fill = new BufferGeometry();
      fill.setAttribute('position', new Float32BufferAttribute(c.triangles, 3));
      fill.setAttribute('uv', new Float32BufferAttribute(c.uvs.map((x) => (x * 30) / d), 2));
      const line = new BufferGeometry();
      line.setAttribute('position', new Float32BufferAttribute(c.outline, 3));
      return { fill, line, color: `hsl(${(ids.indexOf(b.inst) * 137) % 360}, 55%, 78%)`, area: c.area };
    });
  }, [bodies, s.section, s.plane, s.offset, s.whole]);
  useEffect(() => () => geos.forEach((g) => { g.fill.dispose(); g.line.dispose(); }), [geos]);
  return (
    <>
      {geos.map((g, i) => (
        <group key={i} name="asm-section">
          <mesh geometry={g.fill} onClick={(e) => e.stopPropagation()} onPointerMove={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}>
            <meshBasicMaterial map={hatchTexture()} color={g.color} side={DoubleSide} polygonOffset polygonOffsetFactor={1} polygonOffsetUnits={1} />
          </mesh>
          <lineSegments geometry={g.line} raycast={() => {}}><lineBasicMaterial color="#ffd166" /></lineSegments>
        </group>
      ))}
    </>
  );
}

const Btn = ({ on, onClick, children, testid }: { on: boolean; onClick: () => void; children: React.ReactNode; testid?: string }) => <button type="button" data-testid={testid} aria-pressed={on} onClick={onClick} className={`rounded-md border px-1.5 py-1 text-[11.5px] font-bold ${on ? 'border-accent bg-accent text-white' : 'border-line bg-surface-2 text-muted hover:text-ink'}`}>{children}</button>;
const Num = ({ label, value, unit, min, max, on, testid }: { label: string; value: number; unit: string; min: number; max: number; on: (v: number) => void; testid?: string }) => <label className="flex items-center justify-between gap-2 text-muted">{label}<span className="flex items-center gap-1"><input type="number" data-testid={testid} value={value} min={min} max={max} className="w-[60px] rounded-md border border-line bg-surface-2 px-1 py-0.5 font-mono text-ink" onChange={(e) => { const v = e.target.valueAsNumber; if (Number.isFinite(v)) on(Math.max(min, Math.min(max, v))); }} />{unit}</span></label>;
const cm2 = (a: number) => `${(a / 100).toFixed(2)} cm²`;
const Key = ({ c, children }: { c: string; children: React.ReactNode }) => <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: c }} />{children}</span>;

export function AsmInspectPanel({ solved }: { solved: Posed }) {
  const s = useAsmInspect();
  const instances = useAsm((x) => x.asm.instances);
  const bodies = useWorldBodies(solved, s.section || s.analysis !== 'none');
  const list = useMemo(() => bodies.map((b) => b.body), [bodies]);
  const range = useMemo(() => (list.length ? sectionRange(list, { plane: s.plane, face: null, flip: false }) : ([0, 1] as [number, number])), [list, s.plane]);
  const areas = useMemo(() => (list.length && (s.analysis === 'draft' || s.analysis === 'overhang') ? analysisAreas(list, s.analysis, s) : null), [list, s.analysis, s.pull, s.draft, s.overhang]); // eslint-disable-line react-hooks/exhaustive-deps
  const cut = useMemo(() => {
    if (!s.section) return 0;
    const { n, base } = sectionFrame({ plane: s.plane, face: null, flip: false });
    return bodies.filter((b) => !s.whole.includes(b.inst)).reduce((a, b) => a + sectionCut(b.body, n, base + s.offset).area, 0);
  }, [bodies, s.section, s.plane, s.offset, s.whole]);
  if (!instances.length) return null;
  const middle = (plane: S['plane']) => { const r = sectionRange(list, { plane, face: null, flip: false }); return (r[0] + r[1]) / 2; };
  return (
    <div className="absolute right-3 top-3 z-10 flex w-[250px] flex-col gap-2 text-[12px]" data-testid="asm-inspect">
      <div className="flex justify-end gap-1">
        <Btn on={s.section} testid="asm-section" onClick={() => set({ section: !s.section })}><Ico name="section" size={14} className="mr-1 inline-block align-[-2px]" />Section</Btn>
        <Btn on={s.analysis !== 'none'} testid="asm-analysis" onClick={() => set({ analysis: s.analysis === 'none' ? 'draft' : 'none' })}><Ico name="analysis" size={14} className="mr-1 inline-block align-[-2px]" />Analysis</Btn>
      </div>
      {s.section && (
        <section className="flex max-h-[300px] flex-col gap-1.5 overflow-y-auto rounded-[9px] border border-line bg-surface/95 p-2.5" aria-label="Section view">
          <div className="grid grid-cols-3 gap-1">{([['XZ', 'Front'], ['XY', 'Top'], ['YZ', 'Right']] as const).map(([p, l]) => <Btn key={p} on={s.plane === p} testid={`asm-section-${p}`} onClick={() => set({ plane: p, offset: middle(p) })}>{l}</Btn>)}</div>
          <input type="range" aria-label="Position of the cut" data-testid="asm-section-slider" min={range[0]} max={range[1]} step={(range[1] - range[0]) / 400 || 0.01} value={s.offset} onChange={(e) => set({ offset: +e.target.value })} />
          <Num label="Position" unit="mm" value={Number(s.offset.toFixed(3))} min={-1e6} max={1e6} on={(offset) => set({ offset })} testid="asm-section-offset" />
          <div className="flex items-center justify-between text-muted"><label className="flex items-center gap-2">Other side <SwitchInput checked={s.flip} label="Other side" onChange={(flip) => set({ flip })} /></label><span data-testid="asm-section-area">Cut area {cm2(cut)}</span></div>
          <span className="text-muted">Leave whole:</span>
          {instances.map((i) => <label key={i.id} className="flex items-center gap-2"><input type="checkbox" data-testid="asm-whole" checked={s.whole.includes(i.id)} onChange={(e) => set({ whole: e.target.checked ? [...s.whole, i.id] : s.whole.filter((x) => x !== i.id) })} /><span className="truncate">{i.name}</span></label>)}
        </section>
      )}
      {s.analysis !== 'none' && (
        <section className="flex flex-col gap-1.5 rounded-[9px] border border-line bg-surface/95 p-2.5" aria-label="Surface analysis">
          <div className="grid grid-cols-3 gap-1">{([['draft', 'Draft'], ['overhang', 'Overhang'], ['zebra', 'Zebra']] as const).map(([k, l]) => <Btn key={k} on={s.analysis === k} testid={`asm-analysis-${k}`} onClick={() => set({ analysis: k })}>{l}</Btn>)}</div>
          {s.analysis === 'draft' && <><AxisSelect value={s.pull} onChange={(pull) => set({ pull })} /><Num label="Draft needed" unit="°" value={s.draft} min={0.1} max={45} on={(draft) => set({ draft })} /></>}
          {s.analysis === 'overhang' && <Num label="Without support up to" unit="°" value={s.overhang} min={0} max={89} on={(overhang) => set({ overhang })} />}
          {s.analysis === 'zebra' && <Num label="Stripes" unit="" value={s.stripes} min={2} max={60} on={(stripes) => set({ stripes })} />}
          {areas && s.analysis === 'draft' && <div className="flex flex-col gap-0.5" data-testid="asm-legend"><Key c={COL.good}>Enough draft: {cm2(areas[0])}</Key><Key c={COL.other}>Enough, other half: {cm2(areas[2])}</Key><Key c={COL.bad}>Too little: {cm2(areas[1])}</Key></div>}
          {areas && s.analysis === 'overhang' && <div className="flex flex-col gap-0.5" data-testid="asm-legend"><Key c={COL.good}>Prints without support: {cm2(areas[0])}</Key><Key c={COL.flat}>Lies on the bed: {cm2(areas[2])}</Key><Key c={COL.bad}>Needs support: {cm2(areas[1])}</Key></div>}
        </section>
      )}
    </div>
  );
}
