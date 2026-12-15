// Physics preset scenes: ready-made setups for common demos (Blender's Physics ▸ Quick Effects /
// community presets), each built from real primitives and real physics settings — no placeholders.
// Every preset returns the ids of the objects it created.
import { primitive } from '../mesh/primitives';
import { addObject, say, sid, useStudio, withObject } from '../store';
import type { StudioObject } from '../types';
import { fractureGlassShatter } from './fracture';
import { addForceField } from './actions';
import { DEFAULT_CLOTH, DEFAULT_DOMAIN, DEFAULT_FIELD, DEFAULT_RIGID, newParticleSystem } from './types';

function addFloor(size = 500): StudioObject {
  return addObject('Floor', primitive('plane', { size }), [0, 0, 0], { physics: { rigid: { ...DEFAULT_RIGID, type: 'passive', shape: 'mesh' } } });
}
const pinGroup = (nv: number, pick: (i: number) => boolean): Float32Array => {
  const g = new Float32Array(nv);
  for (let i = 0; i < nv; i++) if (pick(i)) g[i] = 1;
  return g;
};

/** A row of standing dominoes that topples when the first one is nudged (rigid bodies + Drop/bake). */
export function presetDominoes(count = 10): string[] {
  const ids: string[] = [];
  ids.push(addFloor().id);
  const h = 24, w = 6, th = 2, gap = h * 0.6;
  for (let i = 0; i < count; i++) {
    const o = addObject(`Domino ${i + 1}`, primitive('cube', { size: 1 }), [i * gap, 0, h / 2 + 0.1], {
      scale: [th, w, h], physics: { rigid: { ...DEFAULT_RIGID, type: 'active', shape: 'box', friction: 0.6 } },
    });
    ids.push(o.id);
  }
  // nudge the first domino so it falls into the row
  const s = useStudio.getState();
  const first = s.doc.objects.find((o) => o.id === ids[1]);
  if (first) s.commit('Dominoes', { doc: withObject(s.doc, first.id, { rotation: [0, 0.18, 0] }) });
  say(`Dominoes: ${count} tiles. Bake (Physics tab) or press Play to topple them.`);
  return ids;
}

/** Balls dropped above a floor, with rising bounciness left to right. */
export function presetBouncingBalls(count = 6): string[] {
  const ids: string[] = [addFloor().id];
  for (let i = 0; i < count; i++) {
    const o = addObject(`Ball ${i + 1}`, primitive('icosphere', { radius: 6, subdivisions: 2 }), [(i - (count - 1) / 2) * 16, 0, 40 + i * 4], {
      physics: { rigid: { ...DEFAULT_RIGID, type: 'active', shape: 'sphere', bounciness: i / Math.max(1, count - 1), friction: 0.3 } },
    });
    ids.push(o.id);
  }
  say('Bouncing balls: bake or press Play — bounciness rises from 0 (left) to 1 (right).');
  return ids;
}

/** A Jenga-style stacked tower of alternating box layers (stable until pulled on). */
export function presetJenga(layers = 12): string[] {
  const ids: string[] = [addFloor(400).id];
  const bw = 22.5, bh = 7.5, bd = 7.5, by = 7.5;
  for (let L = 0; L < layers; L++) {
    const rotated = L % 2 === 1;
    for (let k = 0; k < 3; k++) {
      const off = (k - 1) * by;
      const pos: [number, number, number] = rotated ? [0, off, bh / 2 + L * bh + 0.05] : [off, 0, bh / 2 + L * bh + 0.05];
      const scale: [number, number, number] = rotated ? [bd, bw, bh] : [bw, bd, bh];
      const o = addObject(`Jenga ${L + 1}.${k + 1}`, primitive('cube', { size: 1 }), pos, {
        scale, physics: { rigid: { ...DEFAULT_RIGID, type: 'active', shape: 'box', friction: 0.8, bounciness: 0 } },
      });
      ids.push(o.id);
    }
  }
  say(`Jenga tower: ${layers} layers. Bake or Play — it should stand until disturbed.`);
  return ids;
}

/** A vertical cloth pinned along its top edge, hanging under gravity. */
export function presetCurtain(size = 60, subdivisions = 24): string[] {
  const mesh = primitive('grid', { size, subdivisions });
  const n = subdivisions;
  const nv = (n + 1) * (n + 1);
  const topRow = pinGroup(nv, (i) => Math.floor(i / (n + 1)) === n);
  const o = addObject('Curtain', mesh, [0, 0, size * 0.75 + size / 2], {
    rotation: [Math.PI / 2, 0, 0], groups: { Pin: topRow },
    physics: { cloth: { ...DEFAULT_CLOTH, pinGroup: 'Pin', stretch: 1, bend: 0.05, quality: 10 } },
  });
  say('Curtain: cloth pinned along its top edge. Bake or Play to let it hang.');
  return [o.id];
}

/** A cloth pinned along one vertical edge (a pole) with a wind field blowing across it. */
export function presetFlagInWind(size = 50, subdivisions = 20): string[] {
  const mesh = primitive('grid', { size, subdivisions });
  const n = subdivisions;
  const nv = (n + 1) * (n + 1);
  const poleEdge = pinGroup(nv, (i) => i % (n + 1) === 0);
  const flag = addObject('Flag', mesh, [0, 0, size], {
    rotation: [Math.PI / 2, 0, 0], groups: { Pin: poleEdge },
    physics: { cloth: { ...DEFAULT_CLOTH, pinGroup: 'Pin', preset: 'cotton', stretch: 0.97, shear: 0.9, bend: 0.1, quality: 8 } },
  });
  const pole = addObject('Pole', primitive('cylinder', { radius: 1.2, depth: size * 1.3, segments: 12 }), [0, 0, size * 0.65], { display: 'solid' });
  addForceField('wind');
  const s = useStudio.getState();
  const w = s.doc.objects.find((o) => o.name === 'Wind');
  if (w) s.commit('Flag in wind', { doc: withObject(s.doc, w.id, { position: [size * 1.5, 0, size], rotation: [0, Math.PI / 2, 0], physics: { ...w.physics, field: { ...DEFAULT_FIELD, type: 'wind', strength: 6 } } }) });
  say('Flag in wind: cloth pinned to the pole, wind field blowing across it. Bake or Play.');
  return [flag.id, pole.id];
}

/** A flat cloth draped over a sphere; its lowest point should settle near the sphere's top + radius. */
export function presetClothOnSphere(radius = 15, size = 60, subdivisions = 24): string[] {
  const sphere = addObject('Sphere', primitive('icosphere', { radius, subdivisions: 3 }), [0, 0, radius], {
    physics: { rigid: { ...DEFAULT_RIGID, type: 'passive', shape: 'mesh' } },
  });
  const cloth = addObject('Cloth', primitive('grid', { size, subdivisions }), [0, 0, radius * 2 + 4], {
    physics: { cloth: { ...DEFAULT_CLOTH, quality: 10, selfCollision: false } },
  });
  say('Cloth on sphere: bake or Play — it should drape and settle on the sphere.');
  return [sphere.id, cloth.id];
}

/** A fluid domain half-filled with liquid, like a bowl of water settling under gravity. */
export function presetBowlOfFluid(): string[] {
  const size = 60;
  const h = size / 2;
  const v = [-h, -h, 0, h, -h, 0, h, h, 0, -h, h, 0, -h, -h, size, h, -h, size, h, h, size, -h, h, size];
  const f = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
  const domain = addObject('Fluid domain', { v: Float32Array.from(v), fv: Uint32Array.from(f.flat()), fo: Uint32Array.from([0, 4, 8, 12, 16, 20, 24]) }, [0, 0, 0], {
    display: 'wire', renderHide: true,
    physics: { fluid: { role: 'domain', domain: { ...DEFAULT_DOMAIN, fillHeight: 0.35, resolution: 20 }, inflowRate: 0, inflowVelocity: [0, 0, 0] } },
  });
  say('Bowl of fluid: a domain pre-filled with liquid. Bake (Physics tab) to settle it.');
  return [domain.id];
}

/** A head-like sphere with hair grown from its surface (grooming + optional dynamics). */
export function presetHairOnHead(): string[] {
  const head = addObject('Head', primitive('icosphere', { radius: 12, subdivisions: 3 }), [0, 0, 20], {});
  const ps = newParticleSystem(sid('ps'), 'hair');
  ps.count = 2000; ps.hairLength = 10; ps.segments = 6; ps.children = 6; ps.clump = 0.3; ps.curlRadius = 0.5; ps.curlFrequency = 3; ps.dynamics = true; ps.hairGravity = 4;
  const s = useStudio.getState();
  s.commit('Hair on head', { doc: withObject(s.doc, head.id, { physics: { ...head.physics, particles: [ps] } }) });
  say('Hair on head: a groomed hair system with dynamics. Bake (Physics tab) for the droop to settle.');
  return [head.id];
}

/** Glass shatter preset: a pane fractured into many sharp, bouncy-light shards. */
export async function presetGlassBreak(): Promise<string[]> {
  const pane = addObject('Pane', primitive('cube', { size: 1 }), [0, 0, 40], { scale: [40, 2, 30] });
  const ids = await fractureGlassShatter(pane.id, 20);
  say('Glass break: pane fractured into shards. Press Play (or bake) to let them fall.');
  return ids;
}
