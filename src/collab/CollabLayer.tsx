// In-canvas collaboration layer (one per 3D view: Model, CAD, Studio): registers the view's camera for
// presence / follow mode / review viewpoints, tracks where the local pointer is in 3D, drops comment
// pins on click while placing, and draws collaborators' cursors, selections and the comment pins.
import { useEffect, useMemo, useRef } from 'react';
import { useThree } from '@react-three/fiber';
import { Html } from '@react-three/drei';
import { Box3, Plane, Raycaster, Vector2, Vector3, type Intersection, type Object3D } from 'three';
import { useCollab } from './session';
import { useComments, threadsOf, type CommentAnchor, type CommentWs, type V3 } from './commentsStore';
import { goToComment } from './comments';
import { pointer, views } from './views';
import { cadStore, loadedCad, loadedStudio, studioStore } from './docs';
import { useSceneStore } from '../store/useSceneStore';

const r3 = (v: Vector3): V3 => [Math.round(v.x * 1000) / 1000, Math.round(v.y * 1000) / 1000, Math.round(v.z * 1000) / 1000];
const GROUND = new Plane(new Vector3(0, 0, 1), 0);

function objectIdOf(o: Object3D | null): string | undefined {
  for (let x = o; x; x = x.parent) if (typeof x.userData?.objectId === 'string') return x.userData.objectId as string;
  return undefined;
}

/** What a hit is, in words and ids (Model / Studio object, CAD body face). */
export function anchorOf(ws: CommentWs, hit: Intersection | null, ground: Vector3 | null): CommentAnchor | null {
  if (!hit) return ground ? { point: r3(ground), normal: [0, 0, 1], label: 'Ground' } : null;
  const n = hit.face ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld) : null;
  const a: CommentAnchor = { point: r3(hit.point), ...(n ? { normal: r3(n) } : {}), label: 'Point' };
  const id = objectIdOf(hit.object);
  if (ws === 'model' && id) {
    const o = useSceneStore.getState().objects.find((x) => x.id === id);
    return { ...a, objectId: id, label: o?.name ?? 'Object' };
  }
  if (ws === 'studio' && id) {
    const o = loadedStudio()?.useStudio.getState().doc.objects.find((x) => x.id === id);
    return { ...a, objectId: id, label: o?.name ?? 'Object' };
  }
  if (ws === 'cad') {
    const build = loadedCad()?.useCadStore.getState().build;
    const pos = (hit.object as { geometry?: { getAttribute?: (n: string) => { array: ArrayLike<number> } | undefined } }).geometry?.getAttribute?.('position');
    if (build && pos && hit.faceIndex != null) {
      const bi = build.bodies.findIndex((b) => b.vertices.length === pos.array.length);
      const body = build.bodies[bi];
      if (body) {
        const t3 = hit.faceIndex * 3;
        const g = body.faceGroups.find((x) => t3 >= x.start && t3 < x.start + x.count);
        if (g) {
          const f = body.faces[g.faceId];
          return { ...a, body: bi, face: g.faceId, label: `Body ${bi + 1} · face ${g.faceId}${f ? ` (${f.type.toLowerCase()})` : ''}` };
        }
      }
      return { ...a, label: `Body ${bi + 1}` };
    }
  }
  return a;
}

export function CollabLayer({ ws }: { ws: CommentWs }) {
  const { camera, controls, gl, scene, invalidate } = useThree();
  const ray = useMemo(() => new Raycaster(), []);
  const placing = useComments((s) => s.placing);
  const comments = useComments((s) => s.comments);
  const showResolved = useComments((s) => s.showResolved);
  const focused = useComments((s) => s.focused);
  const presence = useCollab((s) => s.presence);
  const peers = useCollab((s) => s.peers);
  const role = useCollab((s) => s.role);
  const sceneObjects = useSceneStore((s) => (ws === 'model' ? s.objects : null));
  const last = useRef(0);

  // this view's document store is loaded: make it known to the collaboration layer (labels, sync)
  useEffect(() => {
    if (ws === 'cad') void cadStore();
    if (ws === 'studio') void studioStore();
  }, [ws]);

  // the view handle (camera + orbit controls)
  useEffect(() => {
    views[ws] = { camera, controls: (controls as never) ?? null, dom: gl.domElement, invalidate: () => invalidate() };
    return () => {
      if (views[ws]?.camera === camera) delete views[ws];
    };
  }, [ws, camera, controls, gl, invalidate]);

  // pointer in 3D (throttled) and comment placement
  useEffect(() => {
    const el = gl.domElement;
    const cast = (cx: number, cy: number) => {
      const r = el.getBoundingClientRect();
      ray.setFromCamera(new Vector2(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1), camera);
      const hits = ray.intersectObjects(scene.children, true).filter((h) => (h.object as { isMesh?: boolean }).isMesh && h.object.visible && !h.object.userData.collab && !(h.object.parent?.type === 'Scene' && h.object.type !== 'Mesh'));
      const hit = hits.find((h) => objectIdOf(h.object) || ws === 'cad') ?? null;
      const g = new Vector3();
      const ground = ray.ray.intersectPlane(GROUND, g) ? g : null;
      return { hit, ground };
    };
    const inside = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom && (e.target === el || el.parentElement?.contains(e.target as Node));
    };
    const onMove = (e: PointerEvent) => {
      const now = performance.now();
      if (now - last.current < 100 || !useCollab.getState().role) return;
      last.current = now;
      if (!inside(e)) return;
      const { hit, ground } = cast(e.clientX, e.clientY);
      const p = hit ? hit.point : ground;
      pointer[ws] = p ? r3(p) : null;
    };
    const onLeave = () => void (pointer[ws] = null);
    const onDown = (e: PointerEvent) => {
      if (!useComments.getState().placing || e.button !== 0 || !inside(e)) return;
      e.stopImmediatePropagation();
      e.preventDefault();
      const { hit, ground } = cast(e.clientX, e.clientY);
      const anchor = anchorOf(ws, hit, ground);
      const v = { ws, pos: r3(camera.position), target: controls ? r3((controls as unknown as { target: Vector3 }).target) : ([0, 0, 0] as V3) };
      useComments.setState({ placing: false, draft: { ws, anchor, view: v } });
    };
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerdown', onDown, true);
    el.addEventListener('pointerleave', onLeave);
    return () => {
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerdown', onDown, true);
      el.removeEventListener('pointerleave', onLeave);
    };
  }, [ws, gl, camera, controls, scene, ray]);

  useEffect(() => {
    gl.domElement.style.cursor = placing ? 'crosshair' : '';
  }, [placing, gl]);

  // redraw when overlays change (Model view renders on demand)
  useEffect(() => invalidate(), [comments, presence, invalidate]);

  const pins = threadsOf(comments, ws).filter((c) => c.anchor && (showResolved || !c.resolved));
  const others = role ? Object.values(presence).filter((p) => p.ws === ws) : [];
  const peerOf = (id: string) => peers.find((p) => p.id === id);

  // collaborators' selections: world boxes of the objects they selected (Model / Studio), face markers (CAD)
  const selBoxes = useMemo(() => {
    const out: Array<{ key: string; color: string; name: string; min: V3; max: V3 }> = [];
    for (const p of others) {
      const peer = peerOf(p.id);
      if (!peer) continue;
      for (const id of p.sel) {
        if (id.startsWith('face:') || id.startsWith('edge:')) continue;
        let obj: Object3D | undefined;
        scene.traverse((o) => {
          if (!obj && o.userData?.objectId === id && !o.userData.armature) obj = o;
        });
        if (!obj) continue;
        const b = new Box3().setFromObject(obj);
        if (b.isEmpty()) continue;
        out.push({ key: `${p.id}:${id}`, color: peer.color, name: peer.name, min: r3(b.min), max: r3(b.max) });
      }
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [presence, peers, sceneObjects, scene]);

  return (
    <group userData={{ collab: true }}>
      {others.map((p) => {
        const peer = peerOf(p.id);
        if (!peer || !p.cursor) return null;
        return (
          <Html key={p.id} position={p.cursor} style={{ pointerEvents: 'none' }} zIndexRange={[30, 20]}>
            <div data-testid="remote-cursor" data-peer={peer.name} className="flex items-start gap-1" style={{ transform: 'translate(-3px,-3px)' }}>
              <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M1 1l13 5-5.5 1.8L6.5 14Z" fill={peer.color} stroke="#000" strokeWidth="0.8" /></svg>
              <span className="whitespace-nowrap rounded px-1 text-[11px] font-bold text-black" style={{ background: peer.color }}>{peer.name}</span>
            </div>
          </Html>
        );
      })}
      {selBoxes.map((b) => (
        <Html key={b.key} position={[(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, b.max[2]]} center style={{ pointerEvents: 'none' }} zIndexRange={[25, 15]}>
          <div data-testid="remote-selection" className="whitespace-nowrap rounded border-2 px-1 text-[10px] font-bold" style={{ borderColor: b.color, color: b.color, background: 'rgba(0,0,0,.55)' }}>
            {b.name} selected
          </div>
        </Html>
      ))}
      {others.flatMap((p) => {
        const peer = peerOf(p.id);
        if (!peer) return [];
        return p.sel.filter((s) => s.startsWith('face:')).map((s, i) => {
          let pt: V3 | null = null;
          try {
            pt = (JSON.parse(s.slice(5)) as { point: V3 }).point;
          } catch {
            /* ignore */
          }
          return pt ? (
            <Html key={`${p.id}f${i}`} position={pt} center style={{ pointerEvents: 'none' }}>
              <div data-testid="remote-face" className="h-3 w-3 rounded-full border-2 border-black" style={{ background: peer.color }} />
            </Html>
          ) : null;
        });
      })}
      {pins.map((c, i) => (
        <Html key={c.id} position={c.anchor!.point} style={{ pointerEvents: 'auto' }} zIndexRange={[40, 30]}>
          <button
            type="button"
            data-testid="comment-pin"
            title={`${c.author}: ${c.text}`}
            onClick={() => goToComment(c.id)}
            className={`grid h-6 min-w-6 -translate-x-1/2 -translate-y-full place-items-center rounded-full rounded-bl-none border-2 px-1 text-[11px] font-extrabold text-black shadow ${focused === c.id ? 'border-white' : 'border-black/60'} ${c.resolved ? 'opacity-50' : ''}`}
            style={{ background: c.color }}
          >
            {i + 1}
          </button>
        </Html>
      ))}
    </group>
  );
}
