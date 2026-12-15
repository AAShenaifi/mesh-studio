import { useEffect, useRef, useState, type PointerEvent as RPointerEvent, type ReactElement } from 'react';
import { Matrix4, Quaternion, Vector3 } from 'three';
import type { Camera } from 'three';
import type { OrbitControls as OrbitControlsImpl } from 'three/addons/controls/OrbitControls.js';
import { useCadStore } from '../cadStore';
import { Ico } from '../../ui/Ico';

// Onshape-style view cube: a translucent 3D cube that follows the camera. Click a face, edge or corner
// to look along it (26 views), drag the cube to orbit, use the arrows to turn the view 90° or roll it,
// and the menu for isometric / dimetric / trimetric and zoom to fit.
// World is Z-up. The cube's CSS frame is x right, y down, z toward the viewer.
const S = 62;
const C = 13; // width of the edge / corner hot zones on each face

type V3 = [number, number, number];
type FaceName = 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom';
/** n = outward normal, u = text right, v = text up — all in world space, matching how the camera
 *  is aimed for that view (see CameraRig), so every label reads correctly when looked at straight on. */
const FACES: Array<{ name: FaceName; label: string; n: V3; u: V3; v: V3 }> = [
  { name: 'front', label: 'FRONT', n: [0, -1, 0], u: [1, 0, 0], v: [0, 0, 1] },
  { name: 'back', label: 'BACK', n: [0, 1, 0], u: [-1, 0, 0], v: [0, 0, 1] },
  { name: 'right', label: 'RIGHT', n: [1, 0, 0], u: [0, 1, 0], v: [0, 0, 1] },
  { name: 'left', label: 'LEFT', n: [-1, 0, 0], u: [0, -1, 0], v: [0, 0, 1] },
  { name: 'top', label: 'TOP', n: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0] },
  { name: 'bottom', label: 'BOTTOM', n: [0, 0, -1], u: [-1, 0, 0], v: [0, 1, 0] },
];

/** world → cube CSS-local: x = x, y = -z (down), z = y. */
const css = (w: V3): V3 => [w[0], -w[2], w[1]];
function faceTransform(f: (typeof FACES)[number]): string {
  const X = css(f.u), Y = css([-f.v[0], -f.v[1], -f.v[2]]), Z = css(f.n);
  const h = S / 2;
  return `matrix3d(${[...X, 0, ...Y, 0, ...Z, 0, Z[0] * h, Z[1] * h, Z[2] * h, 1].join(',')})`;
}

const NAMES: Record<string, string> = { '1,0,0': 'right', '-1,0,0': 'left', '0,1,0': 'back', '0,-1,0': 'front', '0,0,1': 'top', '0,0,-1': 'bottom' };
const dirName = (d: V3) => {
  const parts: string[] = [];
  if (d[2]) parts.push(d[2] > 0 ? 'top' : 'bottom');
  if (d[1]) parts.push(d[1] > 0 ? 'back' : 'front');
  if (d[0]) parts.push(d[0] > 0 ? 'right' : 'left');
  return parts.join('-');
};
const cap = (s: string) => s.replace(/(^|-)(\w)/g, (_m, a: string, b: string) => (a ? ' ' : '') + b.toUpperCase());

/** Look along a cube direction (face, edge or corner; components in -1..1). */
export function aimCube(d: V3) {
  const nz = d.filter((x) => x !== 0).length;
  const s = useCadStore.getState();
  if (nz === 1) s.aim(NAMES[d.join(',')] as FaceName);
  else s.aim('custom', d, [0, 0, 1]);
}

// ---- camera access + animation (driven from the 3D view's frame loop) ----

interface Ctx { camera: Camera; controls: OrbitControlsImpl; invalidate: () => void }
const ctx: { current: Ctx | null } = { current: null };
let anim: { t0: number; ms: number; q0: Quaternion; q1: Quaternion; d0: number; d1: number; t0v: Vector3; t1v: Vector3 } | null = null;

/** Register the CAD camera + orbit controls (called by the 3D view). */
export function bindViewCube(c: Ctx | null) {
  ctx.current = c;
  if (c) c.controls.addEventListener('start', () => { anim = null; });
}

const poseQuat = (eye: Vector3, target: Vector3, up: Vector3) => new Quaternion().setFromRotationMatrix(new Matrix4().lookAt(eye, target, up));

/** Move the camera to a new eye / up / target, animated (ms = 0 → jump). */
export function flyTo(eye: Vector3, up: Vector3, target: Vector3, ms = 300) {
  const c = ctx.current;
  if (!c) return;
  const cam = c.camera;
  const t0v = c.controls.target.clone();
  if (ms <= 0 || typeof window === 'undefined') {
    anim = null;
    cam.position.copy(eye);
    cam.up.copy(up);
    c.controls.target.copy(target);
    cam.lookAt(target);
    c.controls.update();
    c.invalidate();
    return;
  }
  anim = {
    t0: performance.now(), ms,
    q0: cam.quaternion.clone(), q1: poseQuat(eye, target, up),
    d0: cam.position.distanceTo(t0v), d1: eye.distanceTo(target),
    t0v, t1v: target.clone(),
  };
  c.invalidate();
}

function step() {
  const c = ctx.current;
  if (!c || !anim) return;
  const k = Math.min(1, (performance.now() - anim.t0) / anim.ms);
  const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2; // ease in-out
  const q = anim.q0.clone().slerp(anim.q1, e);
  const target = anim.t0v.clone().lerp(anim.t1v, e);
  const dist = anim.d0 + (anim.d1 - anim.d0) * e;
  const cam = c.camera;
  cam.up.copy(new Vector3(0, 1, 0).applyQuaternion(q));
  cam.position.copy(target).add(new Vector3(0, 0, 1).applyQuaternion(q).multiplyScalar(dist));
  cam.quaternion.copy(q);
  c.controls.target.copy(target);
  if (k >= 1) {
    anim = null;
    cam.lookAt(target);
    c.controls.update();
  }
  c.invalidate();
}

/** Eye offset (target → camera), up and right vectors; while the camera is flying, those of where it lands. */
function frame() {
  const c = ctx.current!;
  // mid-flight the camera is between two views: fit / rotate must build on the view it is heading to
  const target = anim ? anim.t1v.clone() : c.controls.target.clone();
  const off = anim ? new Vector3(0, 0, 1).applyQuaternion(anim.q1).multiplyScalar(anim.d1) : c.camera.position.clone().sub(target);
  const fwd = off.clone().negate().normalize();
  const up = (anim ? new Vector3(0, 1, 0).applyQuaternion(anim.q1) : c.camera.up.clone()).projectOnPlane(fwd).normalize();
  const right = fwd.clone().cross(up).normalize();
  return { c, off, fwd, up, right, target };
}

/** Turn the view 90° (or any angle): axis 'up' = left/right, 'right' = up/down, 'view' = roll. */
export function rotateView(axis: 'up' | 'right' | 'view', deg: number) {
  if (!ctx.current) return;
  const { off, fwd, up, right, target } = frame();
  const ax = axis === 'up' ? up : axis === 'right' ? right : fwd;
  const q = new Quaternion().setFromAxisAngle(ax, (deg * Math.PI) / 180);
  const eye = target.clone().add(off.applyQuaternion(q));
  flyTo(eye, up.applyQuaternion(q), target);
  useCadStore.setState({ view: 'custom' });
}

/** Free orbit by a screen-space drag on the cube. */
function orbitBy(dx: number, dy: number) {
  if (!ctx.current) return;
  anim = null;
  const { c, off, up, right } = frame();
  const q = new Quaternion().setFromAxisAngle(up, -dx * 0.012).multiply(new Quaternion().setFromAxisAngle(right, -dy * 0.012));
  c.camera.position.copy(c.controls.target).add(off.applyQuaternion(q));
  c.camera.up.copy(up.applyQuaternion(q));
  c.camera.lookAt(c.controls.target);
  c.invalidate();
}

/** Keep the current direction and roll, refit the model (Onshape "Zoom to fit"). */
export function zoomToFit() {
  if (!ctx.current) return;
  const { off, up } = frame();
  const d = off.normalize();
  useCadStore.getState().aim('custom', [d.x, d.y, d.z], [up.x, up.y, up.z]);
}

const tmp = new Matrix4();
const flip = new Matrix4().set(1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);
const mInv = new Matrix4().set(1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1); // world ← css-local

/** Called every frame from the 3D view: advance any camera animation and turn the cube like the camera. */
export function syncViewCube(camera: Camera) {
  step();
  const el = document.getElementById('viewcube-inner');
  if (!el) return;
  camera.updateMatrixWorld();
  tmp.copy(camera.matrixWorldInverse).setPosition(0, 0, 0);
  const m = new Matrix4().multiplyMatrices(flip, tmp).multiply(mInv);
  el.style.transform = `matrix3d(${m.elements.join(',')})`;
}

// ---- the widget ----

const PRESETS: Array<{ label: string; run: () => void; testid: string }> = [
  { label: 'Isometric', testid: 'iso', run: () => useCadStore.getState().aim('custom', [1, -1, 1], [0, 0, 1]) },
  { label: 'Dimetric', testid: 'dimetric', run: () => useCadStore.getState().aim('custom', [0.6614, -0.6614, 0.3535], [0, 0, 1]) },
  { label: 'Trimetric', testid: 'trimetric', run: () => useCadStore.getState().aim('custom', [0.453, -0.785, 0.4226], [0, 0, 1]) },
  ...FACES.map((f) => ({ label: cap(f.name), testid: f.name, run: () => useCadStore.getState().aim(f.name) })),
  { label: 'Zoom to fit', testid: 'fit', run: zoomToFit },
];

function Arrow({ dir, onClick, title, testid }: { dir: 'up' | 'down' | 'left' | 'right'; onClick: () => void; title: string; testid: string }) {
  const rot = { up: 0, right: 90, down: 180, left: 270 }[dir];
  return (
    <button type="button" title={title} onClick={onClick} data-testid={testid} className="flex h-4 w-4 items-center justify-center text-muted/70 hover:text-accent">
      <svg width="10" height="8" viewBox="0 0 10 8" style={{ transform: `rotate(${rot}deg)` }} aria-hidden>
        <path d="M5 0 L10 8 L0 8 Z" fill="currentColor" />
      </svg>
    </button>
  );
}

function RollArrow({ cw, onClick }: { cw: boolean; onClick: () => void }) {
  return (
    <button type="button" title={cw ? 'Roll view 90° clockwise' : 'Roll view 90° counter-clockwise'} onClick={onClick} data-testid={cw ? 'viewcube-roll-cw' : 'viewcube-roll-ccw'} className="flex h-5 w-5 items-center justify-center text-muted/70 hover:text-accent">
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" style={cw ? undefined : { transform: 'scaleX(-1)' }} aria-hidden>
        <path d="M3 9 A5.5 5.5 0 0 1 12.5 5" />
        <path d="M9.5 3.6 L12.8 5.2 L12.4 1.6" strokeLinejoin="round" />
      </svg>
    </button>
  );
}

export function ViewCube() {
  const [hover, setHover] = useState<string | null>(null);
  const [menu, setMenu] = useState(false);
  const drag = useRef<{ x: number; y: number; moved: boolean; id: number } | null>(null);
  const suppressClick = useRef(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menu) return;
    const close = (e: PointerEvent) => { if (!menuRef.current?.contains(e.target as Node)) setMenu(false); };
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [menu]);

  const onPointerDown = (e: RPointerEvent) => {
    if (e.button !== 0) return;
    drag.current = { x: e.clientX, y: e.clientY, moved: false, id: e.pointerId };
    suppressClick.current = false;
  };
  const onPointerMove = (e: RPointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < 4) return;
    if (!d.moved) { d.moved = true; (e.currentTarget as HTMLElement).setPointerCapture(d.id); setHover(null); }
    orbitBy(dx, dy);
    d.x = e.clientX;
    d.y = e.clientY;
  };
  const onPointerUp = () => {
    if (drag.current?.moved) { suppressClick.current = true; useCadStore.setState({ view: 'custom' }); }
    drag.current = null;
  };

  const zones = (f: (typeof FACES)[number]) => {
    const out: ReactElement[] = [];
    for (const j of [1, 0, -1]) for (const i of [-1, 0, 1]) {
      const d: V3 = [0, 0, 0];
      for (let k = 0; k < 3; k++) d[k] = f.n[k]! + i * f.u[k]! + j * f.v[k]!;
      const key = d.join(',');
      const kind = i === 0 && j === 0 ? 'face' : i !== 0 && j !== 0 ? 'corner' : 'edge';
      const name = kind === 'face' ? f.name : dirName(d);
      const left = i < 0 ? 0 : i === 0 ? C : S - C, width = i === 0 ? S - 2 * C : C;
      const top = j > 0 ? 0 : j === 0 ? C : S - C, height = j === 0 ? S - 2 * C : C;
      const attrs = kind === 'face' ? { 'data-viewcube-face': f.name } : kind === 'edge' ? { 'data-viewcube-edge': name } : { 'data-viewcube-corner': name };
      out.push(
        <button
          key={key}
          type="button"
          title={`${cap(name)} view`}
          {...attrs}
          onPointerEnter={() => !drag.current?.moved && setHover(key)}
          onPointerLeave={() => setHover((h) => (h === key ? null : h))}
          onClick={(e) => { if (suppressClick.current) { e.preventDefault(); return; } aimCube(d); }}
          style={{ position: 'absolute', left, top, width, height }}
          className={`flex items-center justify-center text-[8.5px] font-extrabold tracking-wide transition-colors ${hover === key ? 'bg-accent/80 text-white' : 'text-ink/75'}`}
        >
          {kind === 'face' ? f.label : null}
        </button>,
      );
    }
    return out;
  };

  return (
    <div className="absolute right-3 top-3 z-10 flex select-none flex-col items-center" data-testid="viewcube">
      <div className="grid grid-cols-[20px_auto_20px] grid-rows-[20px_auto_20px] items-center justify-items-center">
        <RollArrow cw={false} onClick={() => rotateView('view', 90)} />
        <Arrow dir="up" title="Rotate view 90° up" testid="viewcube-rot-up" onClick={() => rotateView('right', 90)} />
        <RollArrow cw onClick={() => rotateView('view', -90)} />
        <Arrow dir="left" title="Rotate view 90° left" testid="viewcube-rot-left" onClick={() => rotateView('up', 90)} />
        <div
          style={{ width: S, height: S, perspective: 260, margin: 8, touchAction: 'none' }}
          className="relative cursor-grab active:cursor-grabbing"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          data-testid="viewcube-drag"
        >
          <div id="viewcube-inner" style={{ width: S, height: S, transformStyle: 'preserve-3d', position: 'relative' }}>
            {FACES.map((f) => (
              <div
                key={f.name}
                data-viewcube-side={f.name}
                style={{ position: 'absolute', width: S, height: S, transform: faceTransform(f), backfaceVisibility: 'hidden' }}
                className="border border-line-strong/80 bg-surface-2/55 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.04)]"
              >
                {zones(f)}
              </div>
            ))}
          </div>
        </div>
        <Arrow dir="right" title="Rotate view 90° right" testid="viewcube-rot-right" onClick={() => rotateView('up', -90)} />
        <span />
        <Arrow dir="down" title="Rotate view 90° down" testid="viewcube-rot-down" onClick={() => rotateView('right', -90)} />
        <span />
      </div>
      <div className="mt-0.5 flex items-center gap-1" ref={menuRef}>
        <button type="button" title="Isometric view (home)" onClick={() => useCadStore.getState().aim('iso')} className="flex h-7 w-7 items-center justify-center rounded-md border border-line bg-surface/90 text-muted hover:bg-surface-3 hover:text-ink" data-testid="viewcube-home">
          <Ico name="iso" size={16} />
        </button>
        <div className="relative">
          <button type="button" title="Views" onClick={() => setMenu((m) => !m)} aria-expanded={menu} className="flex h-7 items-center gap-0.5 rounded-md border border-line bg-surface/90 px-1.5 text-muted hover:bg-surface-3 hover:text-ink" data-testid="viewcube-menu">
            <Ico name="iso" size={14} />
            <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden><path d="M1 2.5 L4 5.5 L7 2.5" stroke="currentColor" strokeWidth="1.4" fill="none" /></svg>
          </button>
          {menu && (
            <div role="menu" className="absolute right-0 top-8 w-36 rounded-md border border-line bg-surface py-1 text-[12px] shadow-lg">
              {PRESETS.map((p, i) => (
                <button
                  key={p.testid}
                  type="button"
                  role="menuitem"
                  data-viewcube-preset={p.testid}
                  onClick={() => { p.run(); setMenu(false); }}
                  className={`block w-full px-3 py-1 text-left text-ink hover:bg-surface-3 ${i === 3 || i === PRESETS.length - 1 ? 'border-t border-line' : ''}`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
