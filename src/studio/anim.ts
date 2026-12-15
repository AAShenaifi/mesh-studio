// Keyframe animation: channels on objects, auto-clamped Bézier / linear / constant interpolation,
// a timeline with playback, and helpers (turntable, camera orbit).
import type { Keyframe, StudioDoc, StudioObject } from './types';
import { IDENTITY_POSE } from './rig';
import { blendValue, curveValue, fcurveValue, nlaValues } from './fcurve';
import type { Action } from './ext/types';
import { applyRagdollCache, applyRigidCache, caches } from './physics/cache';
import { DEFAULT_TIMELINE, lookAtRotation, say, sid, timelineOf, useStudio } from './store';

export const TRANSFORM_CHANNELS = ['position.0', 'position.1', 'position.2', 'rotation.0', 'rotation.1', 'rotation.2', 'scale.0', 'scale.1', 'scale.2'] as const;
export const CHANNEL_LABEL: Record<string, string> = {
  'position.0': 'X Location', 'position.1': 'Y Location', 'position.2': 'Z Location',
  'rotation.0': 'X Rotation', 'rotation.1': 'Y Rotation', 'rotation.2': 'Z Rotation',
  'scale.0': 'X Scale', 'scale.1': 'Y Scale', 'scale.2': 'Z Scale',
  'light.power': 'Light power', 'camera.lens': 'Focal length', 'camera.focusDistance': 'Focus distance', visible: 'Visible',
};

/** Value of a channel on an object. */
export function getChannel(o: StudioObject, ch: string): number | undefined {
  // shape key values ("key.<id>")
  if (ch.startsWith('key.')) return o.shapeKeys?.keys.find((k) => k.id === ch.slice(4))?.value;
  if (ch.startsWith('pose.')) {
    const [, bone, part, idx] = ch.split('.') as [string, string, 'rot' | 'loc' | 'scale', string];
    if (!o.armature || !o.armature.bones.some((b) => b.id === bone)) return undefined;
    const p = o.armature.pose[bone] ?? IDENTITY_POSE;
    return p[part]?.[Number(idx)];
  }
  const [k, i] = ch.split('.') as [string, string | undefined];
  if (k === 'position' || k === 'rotation' || k === 'scale') return o[k][Number(i)];
  if (k === 'light') return o.light ? (o.light as unknown as Record<string, number>)[i!] : undefined;
  if (k === 'camera') return o.camera ? (o.camera as unknown as Record<string, number>)[i!] : undefined;
  if (k === 'visible') return o.visible ? 1 : 0;
  return undefined;
}

export function setChannel(o: StudioObject, ch: string, v: number): StudioObject {
  if (ch.startsWith('key.')) {
    if (!o.shapeKeys) return o;
    return { ...o, shapeKeys: { ...o.shapeKeys, keys: o.shapeKeys.keys.map((k) => (k.id === ch.slice(4) ? { ...k, value: Math.max(k.min, Math.min(k.max, v)) } : k)) } };
  }
  if (ch.startsWith('pose.')) {
    const [, bone, part, idx] = ch.split('.') as [string, string, 'rot' | 'loc' | 'scale', string];
    if (!o.armature) return o;
    const p = o.armature.pose[bone] ?? IDENTITY_POSE;
    const arr = [...p[part]] as [number, number, number];
    arr[Number(idx)] = v;
    return { ...o, armature: { ...o.armature, pose: { ...o.armature.pose, [bone]: { ...p, [part]: arr } } } };
  }
  const [k, i] = ch.split('.') as [string, string | undefined];
  if (k === 'position' || k === 'rotation' || k === 'scale') {
    const arr = [...o[k]] as [number, number, number];
    arr[Number(i)] = v;
    return { ...o, [k]: arr };
  }
  if (k === 'light' && o.light) return { ...o, light: { ...o.light, [i!]: v } };
  if (k === 'camera' && o.camera) return { ...o, camera: { ...o.camera, [i!]: v } };
  if (k === 'visible') return { ...o, visible: v >= 0.5 };
  return o;
}

/** Value of a curve at a frame (Bézier handles, easing, linear, constant). */
export const evalCurve = curveValue;

/** One object at a frame: NLA strips from the bottom track up, then its own keys on top. */
function animated(o: StudioObject, actions: Action[], frame: number): StudioObject {
  let out = o;
  const nla = o.nla && !o.nla.tweak && o.nla.tracks.length ? o.nla : null;
  const below = nla ? nlaValues(nla, actions, frame, (ch) => nla.base?.[ch] ?? getChannel(o, ch)) : null;
  for (const [ch, v] of below ?? []) out = setChannel(out, ch, v);
  for (const [ch, keys] of Object.entries(o.anim ?? {})) {
    if (!keys.length) continue;
    const v = fcurveValue(keys, o.fmods?.[ch], frame);
    const under = below?.get(ch);
    out = setChannel(out, ch, under === undefined ? v : blendValue(ch, under, v, nla!.actionInfluence ?? 1, nla!.actionBlend ?? 'replace'));
  }
  return out;
}

/** The document with every animated channel set to its value at `frame` (cameras follow Track To). */
export function animatedDoc(doc: StudioDoc, frame: number): StudioDoc {
  let changed = false;
  // baked rigid-body / ragdoll simulation (physics cache) overrides keyed transforms and bone pose
  const rigid = (o: StudioObject) => {
    if (!caches.rigid.has(o.id) && !caches.ragdoll.has(o.id)) return o;
    changed = true;
    return applyRagdollCache(applyRigidCache(o, frame), frame);
  };
  const objects = doc.objects.map((o) => {
    if (!hasAnimation(o)) return rigid(o);
    changed = true;
    const out = animated(o, doc.actions ?? [], frame);
    return rigid(out);
  });
  // Track To: keep cameras / lights aimed at their target
  const withTrack = objects.map((o) => {
    const target = o.camera?.target ? objects.find((x) => x.id === o.camera!.target) : null;
    if (!target) return o;
    changed = true;
    return { ...o, rotation: lookAtRotation(o.position, target.position) };
  });
  // cameras bound to markers
  const cam = (doc.markers ?? []).reduce<string | undefined>((a, m) => (m.camera && m.frame <= frame && doc.objects.some((o) => o.id === m.camera) ? m.camera : a), undefined);
  if (cam && cam !== doc.activeCamera) return { ...doc, objects: changed ? withTrack : doc.objects, activeCamera: cam };
  return changed ? { ...doc, objects: withTrack } : doc;
}

export const hasAnimation = (o: StudioObject) => (!!o.anim && Object.values(o.anim).some((k) => k.length)) || !!o.nla?.tracks.some((t) => t.strips.length);

/** Every keyed frame of the given objects (sorted, unique). */
export function keyFrames(objs: StudioObject[]): number[] {
  const set = new Set<number>();
  for (const o of objs) for (const keys of Object.values(o.anim ?? {})) for (const k of keys) set.add(k.frame);
  return [...set].sort((a, b) => a - b);
}

function upsert(keys: Keyframe[] = [], frame: number, value: number, interp: Keyframe['interp'] = 'bezier'): Keyframe[] {
  const out = keys.filter((k) => k.frame !== frame);
  // a key that is set again keeps its easing, and its handles move along
  const old = keys.find((k) => k.frame === frame);
  const d = old ? value - old.value : 0;
  out.push({ ...(old ?? { frame, interp }), frame, value, ...(old?.hl ? { hl: [old.hl[0], old.hl[1] + d] as [number, number] } : {}), ...(old?.hr ? { hr: [old.hr[0], old.hr[1] + d] as [number, number] } : {}) });
  return out.sort((a, b) => a.frame - b.frame);
}

export type KeyGroup = 'location' | 'rotation' | 'scale' | 'locrotscale' | 'light' | 'camera';
const GROUP: Record<KeyGroup, string[]> = {
  location: ['position.0', 'position.1', 'position.2'],
  rotation: ['rotation.0', 'rotation.1', 'rotation.2'],
  scale: ['scale.0', 'scale.1', 'scale.2'],
  locrotscale: [...TRANSFORM_CHANNELS],
  light: ['light.power'],
  camera: ['camera.lens', 'camera.focusDistance'],
};

/** I: keys the selected objects' channels at the current frame. */
export function insertKeyframes(group: KeyGroup = 'locrotscale', ids?: string[]) {
  const s = useStudio.getState();
  const frame = timelineOf(s.doc).frame;
  const targets = ids ?? s.selected;
  if (!targets.length) return say('Select objects to key.');
  const doc = {
    ...s.doc,
    objects: s.doc.objects.map((o) => {
      if (!targets.includes(o.id)) return o;
      const anim = { ...(o.anim ?? {}) };
      const chans = group === 'locrotscale' ? [...GROUP.locrotscale, ...(o.light ? GROUP.light : []), ...(o.camera ? ['camera.lens'] : [])] : GROUP[group];
      for (const ch of chans) {
        const v = getChannel(o, ch);
        if (v !== undefined) anim[ch] = upsert(anim[ch], frame, v);
      }
      return { ...o, anim };
    }),
  };
  s.commit(`Insert keyframe (frame ${frame})`, { doc });
  say(`Keyframe inserted at frame ${frame}`);
}

export function deleteKeyframes(ids?: string[]) {
  const s = useStudio.getState();
  const frame = timelineOf(s.doc).frame;
  const targets = ids ?? s.selected;
  const doc = {
    ...s.doc,
    objects: s.doc.objects.map((o) => {
      if (!targets.includes(o.id) || !o.anim) return o;
      const anim: Record<string, Keyframe[]> = {};
      for (const [ch, keys] of Object.entries(o.anim)) {
        const k = keys.filter((x) => x.frame !== frame);
        if (k.length) anim[ch] = k;
      }
      return { ...o, anim };
    }),
  };
  s.commit(`Delete keyframe (frame ${frame})`, { doc });
}

export function clearAnimation(ids?: string[]) {
  const s = useStudio.getState();
  const targets = ids ?? s.selected;
  s.commit('Clear animation', { doc: { ...s.doc, objects: s.doc.objects.map((o) => (targets.includes(o.id) ? { ...o, anim: undefined, fmods: undefined, nla: undefined } : o)) } });
}

/** Moves / retimes keys of one object (dope sheet drag). */
export function moveKeys(id: string, fromFrame: number, toFrame: number) {
  const s = useStudio.getState();
  if (fromFrame === toFrame) return;
  const doc = {
    ...s.doc,
    objects: s.doc.objects.map((o) => {
      if (o.id !== id || !o.anim) return o;
      const anim: Record<string, Keyframe[]> = {};
      for (const [ch, keys] of Object.entries(o.anim)) {
        const moved = keys.find((k) => k.frame === fromFrame);
        let rest = keys.filter((k) => k.frame !== fromFrame && k.frame !== toFrame);
        const d = toFrame - fromFrame;
        if (moved) rest = [...rest, { ...moved, frame: toFrame, ...(moved.hl ? { hl: [moved.hl[0] + d, moved.hl[1]] as [number, number] } : {}), ...(moved.hr ? { hr: [moved.hr[0] + d, moved.hr[1]] as [number, number] } : {}) }];
        else { const at = keys.find((k) => k.frame === toFrame); if (at) rest = [...rest, at]; }
        anim[ch] = rest.sort((a, b) => a.frame - b.frame);
      }
      return { ...o, anim };
    }),
  };
  s.commit('Move keyframes', { doc });
}

export function setInterpolation(interp: Keyframe['interp'], ids?: string[]) {
  const s = useStudio.getState();
  const targets = ids ?? s.selected;
  const doc = {
    ...s.doc,
    objects: s.doc.objects.map((o) => {
      if (!targets.includes(o.id) || !o.anim) return o;
      const anim: Record<string, Keyframe[]> = {};
      for (const [ch, keys] of Object.entries(o.anim)) anim[ch] = keys.map((k) => ({ ...k, interp }));
      return { ...o, anim };
    }),
  };
  s.commit(`Interpolation: ${interp}`, { doc });
}

// ---------------------------------------------------------------- frames and playback

/** Jumps to a frame: animated channels take their values (no undo step, like Blender). */
export function setFrame(frame: number) {
  const s = useStudio.getState();
  const tl = timelineOf(s.doc);
  const f = Math.round(frame);
  const doc = animatedDoc({ ...s.doc, timeline: { ...tl, frame: f } }, f);
  useStudio.setState({ doc });
}

let raf = 0;
let lastT = 0;
let acc = 0;
export const playback = { playing: false, listeners: new Set<() => void>() };
const notify = () => playback.listeners.forEach((l) => l());

export function play(on = !playback.playing) {
  playback.playing = on;
  cancelAnimationFrame(raf);
  notify();
  if (!on) return;
  lastT = performance.now();
  acc = 0;
  const tick = (t: number) => {
    if (!playback.playing) return;
    const s = useStudio.getState();
    const tl = timelineOf(s.doc);
    acc += (t - lastT) / 1000;
    lastT = t;
    const step = 1 / tl.fps;
    if (acc >= step) {
      const n = Math.floor(acc / step);
      acc -= n * step;
      let f = tl.frame + n;
      if (f > tl.end) f = tl.start + ((f - tl.start) % (tl.end - tl.start + 1));
      setFrame(f);
    }
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
}

export function setTimeline(patch: Partial<StudioDoc['timeline'] & object>) {
  const s = useStudio.getState();
  s.commit('Timeline', { doc: { ...s.doc, timeline: { ...DEFAULT_TIMELINE, ...s.doc.timeline, ...patch } } });
}

export function jumpKey(dir: 1 | -1) {
  const s = useStudio.getState();
  const objs = s.doc.objects.filter((o) => s.selected.includes(o.id));
  const frames = keyFrames(objs.length ? objs : s.doc.objects);
  const cur = timelineOf(s.doc).frame;
  const f = dir > 0 ? frames.find((x) => x > cur) : [...frames].reverse().find((x) => x < cur);
  if (f !== undefined) setFrame(f);
}

// ---------------------------------------------------------------- helpers

/** Turntable: the selected objects spin once around Z over the frame range. */
export function turntable(turns = 1) {
  const s = useStudio.getState();
  if (!s.selected.length) return say('Select the objects to spin.');
  const tl = timelineOf(s.doc);
  const doc = {
    ...s.doc,
    objects: s.doc.objects.map((o) => {
      if (!s.selected.includes(o.id)) return o;
      const z0 = o.rotation[2];
      return { ...o, anim: { ...(o.anim ?? {}), 'rotation.2': [{ frame: tl.start, value: z0, interp: 'linear' as const }, { frame: tl.end + 1, value: z0 + Math.PI * 2 * turns, interp: 'linear' as const }] } };
    }),
  };
  s.commit('Turntable', { doc });
  say(`Turntable: ${turns} turn${turns === 1 ? '' : 's'} over frames ${tl.start}–${tl.end}`);
}

/** Camera orbit: the active camera circles the selected object (or the 3D cursor) looking at it. */
export function cameraOrbit(turns = 1) {
  const s = useStudio.getState();
  const cam = s.doc.objects.find((o) => o.id === s.doc.activeCamera && o.kind === 'camera') ?? s.doc.objects.find((o) => o.kind === 'camera');
  if (!cam) return say('Add a camera first (Add ▸ Camera).');
  const target = s.doc.objects.find((o) => s.selected.includes(o.id) && o.id !== cam.id);
  const c: [number, number, number] = target ? [...target.position] : [...s.doc.cursor];
  const tl = timelineOf(s.doc);
  const dx = cam.position[0] - c[0], dy = cam.position[1] - c[1];
  const R = Math.hypot(dx, dy) || 100;
  const a0 = Math.atan2(dy, dx);
  const steps = 16 * turns;
  const kx: Keyframe[] = [], ky: Keyframe[] = [];
  for (let i = 0; i <= steps; i++) {
    const f = tl.start + ((tl.end - tl.start) * i) / steps;
    const a = a0 + (Math.PI * 2 * turns * i) / steps;
    kx.push({ frame: f, value: c[0] + Math.cos(a) * R, interp: 'bezier' });
    ky.push({ frame: f, value: c[1] + Math.sin(a) * R, interp: 'bezier' });
  }
  let doc = s.doc;
  let trackId = target?.id;
  if (!trackId) {
    // aim at an empty at the cursor
    const empty: StudioObject = { id: sid(), name: 'Camera target', kind: 'empty', mesh: cam.mesh, position: c, rotation: [0, 0, 0], scale: [1, 1, 1], visible: true, modifiers: [], smooth: false, autoSmooth: 0, materials: [] };
    doc = { ...doc, objects: [...doc.objects, empty] };
    trackId = empty.id;
  }
  doc = { ...doc, objects: doc.objects.map((o) => (o.id === cam.id ? { ...o, camera: { ...o.camera!, target: trackId }, anim: { ...(o.anim ?? {}), 'position.0': kx, 'position.1': ky } } : o)) };
  s.commit('Camera orbit', { doc });
  say('The camera orbits and keeps looking at the target (Track To).');
}


/** Keys the pose of some bones (rotation, location, scale) at the current frame. */
export function insertPoseKeyframes(armId: string, boneIds: string[]) {
  const s = useStudio.getState();
  const frame = timelineOf(s.doc).frame;
  const o = s.doc.objects.find((x) => x.id === armId);
  if (!o?.armature || !boneIds.length) return say('Select a bone to key.');
  const anim = { ...(o.anim ?? {}) };
  for (const b of boneIds) for (const part of ['rot', 'loc', 'scale'] as const) for (let i = 0; i < 3; i++) {
    const ch = `pose.${b}.${part}.${i}`;
    const v = getChannel(o, ch);
    if (v !== undefined) anim[ch] = upsert(anim[ch], frame, v);
  }
  s.commit(`Insert pose keyframe (frame ${frame})`, { doc: { ...s.doc, objects: s.doc.objects.map((x) => (x.id === armId ? { ...x, anim } : x)) } });
  say(`Pose keyframe inserted at frame ${frame}`);
}
