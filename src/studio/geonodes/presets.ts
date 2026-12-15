// Ready-made node trees (Add menu): scatter, array along a curve, rock / terrain displacement, pipe.
import { sid } from '../store';
import type { GeoIface, GeoLink, GeoNode, GeoTree } from './types';

export type PresetKind = 'scatter' | 'array_curve' | 'rock' | 'pipe' | 'voxel_remesh' | 'stairs' | 'fence_curve';

interface B { nodes: GeoNode[]; links: GeoLink[] }
const mk = () => {
  const b: B = { nodes: [], links: [] };
  const node = (type: string, x: number, y: number, values: GeoNode['values'] = {}) => { const id = sid('gn'); b.nodes.push({ id, type, x, y, values }); return id; };
  const link = (from: string, out: string, to: string, inn: string) => { b.links.push({ from, out, to, in: inn }); };
  return { b, node, link };
};
const io = (name: string, type: GeoIface['type'], def?: GeoIface['def'], min?: number, max?: number): GeoIface => ({ id: sid('si'), name, type, ...(def !== undefined ? { def } : {}), ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) });
const GEO_OUT = (): GeoIface[] => [{ id: sid('so'), name: 'Geometry', type: 'geometry' }];

function scatter(): GeoTree {
  const { b, node, link } = mk();
  const gi = node('group_input', 0, 120);
  const dist = node('distribute_points', 260, 40);
  const rnd = node('random_value', 260, 300, { data_type: 'Float' });
  const ico = node('ico_sphere', 260, 520, { Radius: 1, Subdivisions: 1 });
  const inst = node('instance_on_points', 560, 120);
  const real = node('realize_instances', 820, 160);
  const join = node('join', 1040, 120);
  const go = node('group_output', 1260, 120);
  link(gi, 'Geometry', dist, 'Mesh');
  link(gi, 'Density', dist, 'Density');
  link(gi, 'Seed', dist, 'Seed');
  link(gi, 'Scale Min', rnd, 'Min');
  link(gi, 'Scale Max', rnd, 'Max');
  link(gi, 'Seed', rnd, 'Seed');
  link(dist, 'Points', inst, 'Points');
  link(dist, 'Rotation', inst, 'Rotation');
  link(ico, 'Mesh', inst, 'Instance');
  link(rnd, 'Value', inst, 'Scale');
  link(inst, 'Instances', real, 'Geometry');
  link(gi, 'Geometry', join, 'Geometry');
  link(real, 'Geometry', join, 'Geometry');
  link(join, 'Geometry', go, 'Geometry');
  return { id: sid('gt'), name: 'Scatter', ...b, inputs: [io('Geometry', 'geometry'), io('Density', 'float', 0.05, 0), io('Seed', 'int', 0), io('Scale Min', 'float', 0.6, 0), io('Scale Max', 'float', 1.2, 0)], outputs: GEO_OUT() };
}

function arrayCurve(): GeoTree {
  const { b, node, link } = mk();
  const gi = node('group_input', 0, 160);
  const circ = node('curve_circle', 260, 0);
  const obj = node('object_info', 260, 200, { transform_space: 'Relative' });
  const sw = node('switch', 520, 80, { input_type: 'Geometry' });
  const res = node('resample_curve', 760, 80);
  const tan = node('curve_tangent', 760, 300);
  const align = node('align_euler_to_vector', 1000, 300, { axis: 'X' });
  const inst = node('instance_on_points', 1260, 120);
  const real = node('realize_instances', 1520, 120);
  const go = node('group_output', 1760, 120);
  link(gi, 'Radius', circ, 'Radius');
  link(gi, 'Curve Object', obj, 'Object');
  link(gi, 'Use Curve Object', sw, 'Switch');
  link(circ, 'Curve', sw, 'False');
  link(obj, 'Geometry', sw, 'True');
  link(sw, 'Output', res, 'Curve');
  link(gi, 'Count', res, 'Count');
  link(tan, 'Tangent', align, 'Vector');
  link(res, 'Curve', inst, 'Points');
  link(gi, 'Geometry', inst, 'Instance');
  link(align, 'Rotation', inst, 'Rotation');
  link(inst, 'Instances', real, 'Geometry');
  link(real, 'Geometry', go, 'Geometry');
  return { id: sid('gt'), name: 'Array along Curve', ...b, inputs: [io('Geometry', 'geometry'), io('Count', 'int', 12, 1), io('Radius', 'float', 40, 0), io('Use Curve Object', 'bool', false), io('Curve Object', 'object', '')], outputs: GEO_OUT() };
}

function rock(): GeoTree {
  const { b, node, link } = mk();
  const gi = node('group_input', 0, 120);
  const sub = node('subdivision_surface', 260, 60);
  const nrm = node('normal', 260, 300);
  const noise = node('noise_texture', 260, 400, { Detail: 4, Roughness: 0.55 });
  const pos = node('position', 0, 420);
  const off = node('vector_math', 40, 560, { operation: 'Add' });
  const cen = node('math', 520, 400, { operation: 'Subtract', B: 0.5 });
  const amp = node('math', 760, 400, { operation: 'Multiply' });
  const scale = node('vector_math', 1000, 300, { operation: 'Scale' });
  const setp = node('set_position', 1240, 80);
  const go = node('group_output', 1480, 80);
  link(gi, 'Geometry', sub, 'Mesh');
  link(gi, 'Subdivisions', sub, 'Level');
  link(pos, 'Position', off, 'A');
  link(gi, 'Seed Offset', off, 'B');
  link(off, 'Vector', noise, 'Vector');
  link(gi, 'Noise Scale', noise, 'Scale');
  link(noise, 'Fac', cen, 'A');
  link(cen, 'Value', amp, 'A');
  link(gi, 'Strength', amp, 'B');
  link(nrm, 'Normal', scale, 'A');
  link(amp, 'Value', scale, 'Scale');
  link(sub, 'Mesh', setp, 'Geometry');
  link(scale, 'Vector', setp, 'Offset');
  link(setp, 'Geometry', go, 'Geometry');
  return {
    id: sid('gt'), name: 'Rock / Terrain', ...b,
    inputs: [io('Geometry', 'geometry'), io('Subdivisions', 'int', 3, 0, 6), io('Noise Scale', 'float', 0.12, 0), io('Strength', 'float', 6), io('Seed Offset', 'vector', [0, 0, 0])],
    outputs: GEO_OUT(),
  };
}

function pipe(): GeoTree {
  const { b, node, link } = mk();
  const gi = node('group_input', 0, 120);
  const m2c = node('mesh_to_curve', 260, 40);
  const obj = node('object_info', 260, 220, { transform_space: 'Relative' });
  const join = node('join', 520, 100);
  const prof = node('curve_circle', 520, 320);
  const c2m = node('curve_to_mesh', 780, 120);
  const go = node('group_output', 1040, 120);
  link(gi, 'Geometry', m2c, 'Mesh');
  link(gi, 'Curve Object', obj, 'Object');
  link(m2c, 'Curve', join, 'Geometry');
  link(obj, 'Geometry', join, 'Geometry');
  link(gi, 'Resolution', prof, 'Resolution');
  link(gi, 'Radius', prof, 'Radius');
  link(join, 'Geometry', c2m, 'Curve');
  link(prof, 'Curve', c2m, 'Profile Curve');
  link(gi, 'Fill Caps', c2m, 'Fill Caps');
  link(c2m, 'Mesh', go, 'Geometry');
  return { id: sid('gt'), name: 'Pipe from Curve', ...b, inputs: [io('Geometry', 'geometry'), io('Radius', 'float', 1.5, 0), io('Resolution', 'int', 12, 3), io('Fill Caps', 'bool', true), io('Curve Object', 'object', '')], outputs: GEO_OUT() };
}

function voxelRemesh(): GeoTree {
  const { b, node, link } = mk();
  const gi = node('group_input', 0, 120);
  const m2v = node('mesh_to_volume', 260, 60);
  const v2m = node('volume_to_mesh', 560, 60);
  const go = node('group_output', 860, 60);
  link(gi, 'Geometry', m2v, 'Mesh');
  link(gi, 'Voxel Size', m2v, 'Voxel Size');
  link(v2m, 'Mesh', go, 'Geometry');
  link(m2v, 'Volume', v2m, 'Volume');
  link(gi, 'Threshold', v2m, 'Threshold');
  link(gi, 'Smoothing', v2m, 'Smoothing');
  return {
    id: sid('gt'), name: 'Voxel Remesh', ...b,
    inputs: [io('Geometry', 'geometry'), io('Voxel Size', 'float', 0.6, 0.02), io('Threshold', 'float', 0.08, 0), io('Smoothing', 'int', 1, 0, 10)],
    outputs: GEO_OUT(),
  };
}

function stairs(): GeoTree {
  const { b, node, link } = mk();
  const gi = node('group_input', 0, 160);
  const rin = node('repeat_in', 260, 160, { Iterations: 10 });
  const rout = node('repeat_out', 1180, 160, { pair: rin, items: [{ name: 'Geometry', type: 'geometry' }] });
  (b.nodes.find((n) => n.id === rin)!.values as Record<string, unknown>).pair = rout;
  const step = node('cube', 500, 0);
  const mulY = node('math', 500, 220, { operation: 'Multiply' });
  const mulZ = node('math', 500, 320, { operation: 'Multiply' });
  const comb = node('combine_xyz', 740, 260);
  const tf = node('transform', 900, 60);
  const join = node('join', 1040, 160);
  link(gi, 'Step Width', step, 'Size');
  link(rin, 'Iteration', mulY, 'A');
  link(gi, 'Step Depth', mulY, 'B');
  link(rin, 'Iteration', mulZ, 'A');
  link(gi, 'Step Height', mulZ, 'B');
  link(mulY, 'Value', comb, 'Y');
  link(mulZ, 'Value', comb, 'Z');
  link(step, 'Mesh', tf, 'Geometry');
  link(comb, 'Vector', tf, 'Translation');
  link(rin, 'Geometry', join, 'Geometry');
  link(tf, 'Geometry', join, 'Geometry');
  link(join, 'Geometry', rout, 'Geometry');
  link(gi, 'Count', rin, 'Iterations');
  const go = node('group_output', 1420, 160);
  link(rout, 'Geometry', go, 'Geometry');
  return {
    id: sid('gt'), name: 'Stairs', ...b,
    inputs: [io('Geometry', 'geometry'), io('Count', 'int', 10, 1), io('Step Width', 'vector', [10, 10, 2]), io('Step Depth', 'float', 10, 0), io('Step Height', 'float', 2, 0)],
    outputs: GEO_OUT(),
  };
}

function fenceCurve(): GeoTree {
  const { b, node, link } = mk();
  const gi = node('group_input', 0, 160);
  const circP = node('curve_circle', 0, 420, { Resolution: 6 });
  const res = node('resample_curve', 300, 0);
  const tan = node('curve_tangent', 300, 220);
  const align = node('align_euler_to_vector', 560, 220, { axis: 'X' });
  const post = node('cylinder', 300, 420, { Vertices: 8 });
  const instPost = node('instance_on_points', 820, 60);
  const c2m = node('curve_to_mesh', 820, 420);
  const join = node('join', 1100, 160);
  const real = node('realize_instances', 1340, 160);
  const go = node('group_output', 1560, 160);
  link(gi, 'Curve', res, 'Curve');
  link(gi, 'Post Spacing', res, 'Length');
  link(res, 'Curve', instPost, 'Points');
  link(tan, 'Tangent', align, 'Vector');
  link(align, 'Rotation', instPost, 'Rotation');
  link(gi, 'Post Height', post, 'Depth');
  link(gi, 'Post Radius', post, 'Radius');
  link(post, 'Mesh', instPost, 'Instance');
  link(res, 'Curve', c2m, 'Curve');
  link(circP, 'Curve', c2m, 'Profile Curve');
  link(gi, 'Rail Radius', circP, 'Radius');
  link(instPost, 'Instances', join, 'Geometry');
  link(c2m, 'Mesh', join, 'Geometry');
  link(join, 'Geometry', real, 'Geometry');
  link(real, 'Geometry', go, 'Geometry');
  return {
    id: sid('gt'), name: 'Fence along Curve', ...b,
    inputs: [io('Curve', 'geometry'), io('Post Spacing', 'float', 20, 0.1), io('Post Height', 'float', 30, 0), io('Post Radius', 'float', 1.2, 0), io('Rail Radius', 'float', 0.8, 0)],
    outputs: GEO_OUT(),
  };
}

export const PRESETS: Record<PresetKind, { label: string; hint: string; build: () => GeoTree }> = {
  scatter: { label: 'Scatter', hint: 'Instances spheres on the surface (density, seed, random scale)', build: scatter },
  array_curve: { label: 'Array along Curve', hint: 'Copies the object along a circle or a curve object, aligned to the tangent', build: arrayCurve },
  rock: { label: 'Rock / Terrain', hint: 'Subdivides and displaces along the normal with noise', build: rock },
  pipe: { label: 'Pipe from Curve', hint: 'Sweeps a circle along the mesh edges (or a curve object)', build: pipe },
  voxel_remesh: { label: 'Voxel Remesh', hint: 'Mesh to Volume then Volume to Mesh: a watertight, uniform-density remesh', build: voxelRemesh },
  stairs: { label: 'Stairs', hint: 'A Repeat Zone stacks and offsets a step block N times', build: stairs },
  fence_curve: { label: 'Fence along Curve', hint: 'Posts instanced along a curve with a swept rail', build: fenceCurve },
};
