// Script feature (FeatureScript-style): user JavaScript run in the CAD worker against a small,
// curated subset of the replicad API. Worker globals (network, storage, messaging, eval) are shadowed.
import type * as RT from 'replicad';

type R = typeof RT;
type Shape = RT.Shape3D;

const BLOCKED = ['self', 'globalThis', 'window', 'document', 'fetch', 'XMLHttpRequest', 'importScripts', 'postMessage', 'close', 'Worker', 'SharedWorker', 'WebSocket', 'EventSource', 'indexedDB', 'caches', 'Function', 'setTimeout', 'setInterval', 'navigator', 'location', 'Blob', 'URL', 'BroadcastChannel', 'Atomics', 'SharedArrayBuffer', 'WebAssembly', 'r', 'oc'];

/** The functions a script can call (as `api.name`). */
export function scriptApi(r: R) {
  const isShape = (s: unknown): s is Shape => !!s && typeof s === 'object' && 'fuse' in (s as object) && 'faces' in (s as object);
  return Object.freeze({
    // 2D drawings (millimetres): combine with .fuse / .cut / .intersect, then .sketchOnPlane('XY', z).extrude(h)
    draw: r.draw,
    drawCircle: r.drawCircle,
    drawEllipse: r.drawEllipse,
    drawRectangle: r.drawRectangle,
    drawRoundedRectangle: r.drawRoundedRectangle,
    drawPolysides: r.drawPolysides,
    drawPointsInterpolation: r.drawPointsInterpolation,
    // 3D
    makeBox: r.makeBox,
    makeBaseBox: r.makeBaseBox,
    makeCylinder: r.makeCylinder,
    makeSphere: r.makeSphere,
    makeHelix: r.makeHelix,
    makeLine: r.makeLine,
    makeCircle: r.makeCircle,
    makeThreePointArc: r.makeThreePointArc,
    makePolygon: r.makePolygon,
    makeCompound: r.makeCompound,
    assembleWire: r.assembleWire,
    loft: r.loft,
    sweep: (profile: RT.Wire, spine: RT.Wire) => r.genericSweep(profile, spine, { frenet: true }, false),
    plane: (origin: [number, number, number], xDir: [number, number, number], normal: [number, number, number]) => new r.Plane(origin, xDir, normal),
    // helpers
    fuseAll: (list: Shape[]) => {
      const xs = list.filter(isShape);
      if (!xs.length) throw new Error('fuseAll: nothing to fuse');
      return xs.reduce((a, b) => a.fuse(b));
    },
    cutAll: (base: Shape, list: Shape[]) => list.filter(isShape).reduce((a, b) => a.cut(b), base),
    polar: (radius: number, deg: number): [number, number] => [radius * Math.cos((deg * Math.PI) / 180), radius * Math.sin((deg * Math.PI) / 180)],
    range: (n: number) => Array.from({ length: Math.max(0, Math.floor(n)) }, (_, i) => i),
    deg: Math.PI / 180,
  });
}

/** Runs a script; returns one solid (arrays are fused). Errors carry the script line number. */
export function runScript(r: R, code: string, params: Record<string, number>): Shape {
  if (!code.trim()) throw new Error('The script is empty.');
  if (code.length > 100_000) throw new Error('The script is too long.');
  let fn: (...a: unknown[]) => unknown;
  try {
    fn = new Function('api', 'p', 'Math', ...BLOCKED, `"use strict";\n${code}`) as typeof fn;
  } catch (e) {
    throw new Error(`Script syntax error: ${e instanceof Error ? e.message : String(e)}`);
  }
  let out: unknown;
  try {
    out = fn(scriptApi(r), Object.freeze({ ...params }), Math, ...BLOCKED.map(() => undefined));
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    const line = e instanceof Error ? /<anonymous>:(\d+):\d+/.exec(e.stack ?? '')?.[1] : undefined;
    throw new Error(`Script error${line ? ` (line ${Number(line) - 3})` : ''}: ${m}`);
  }
  const list = (Array.isArray(out) ? out : [out]).filter((s) => s && typeof s === 'object' && 'fuse' in (s as object)) as Shape[];
  if (!list.length) throw new Error('The script must return a solid (e.g. return drawing.sketchOnPlane("XY").extrude(5)).');
  return list.reduce((a, b) => a.fuse(b));
}
