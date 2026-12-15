// Custom G-code hooks (PrusaSlicer / Orca "custom G-code" + forum requests): at every layer change,
// at a height, at each filament change, before / after each object, with macros such as
// {layer_num}, {layer_z}, {temp} or {next_extruder}. Simple arithmetic works inside the braces:
// {layer_z + 0.2}, {temp - 5}, {layer_num * 2}. Unknown names are left as they are.
import { layerHeights } from './ranges';

export interface CustomGcodeSpec {
  layerChange?: string;
  toolChange?: string;
  beforeObject?: string;
  afterObject?: string;
  atZ?: Array<{ z: number; gcode: string }>;
}

export type MacroVars = Record<string, number | string>;

/** Evaluates `+ - * /` and parentheses over numbers and variables (no other code runs). */
export function evalExpr(src: string, vars: MacroVars): number | string | null {
  const toks = src.match(/\s*(\d+\.?\d*|\.\d+|[A-Za-z_][A-Za-z0-9_]*|[-+*/()])/g);
  if (!toks || toks.join('').replace(/\s+/g, '') !== src.replace(/\s+/g, '')) return null;
  const t = toks.map((x) => x.trim());
  let i = 0;
  const atom = (): number | string | null => {
    const k = t[i++];
    if (k === undefined) return null;
    if (k === '(') { const v = sum(); if (t[i++] !== ')') return null; return v; }
    if (k === '-') { const v = atom(); return typeof v === 'number' ? -v : null; }
    if (/^[\d.]/.test(k)) return Number(k);
    if (k in vars) return vars[k]!;
    return null;
  };
  const prod = (): number | string | null => {
    let a = atom();
    while (t[i] === '*' || t[i] === '/') {
      const op = t[i++];
      const b = atom();
      if (typeof a !== 'number' || typeof b !== 'number') return null;
      a = op === '*' ? a * b : b === 0 ? null : a / b;
      if (a === null) return null;
    }
    return a;
  };
  const sum = (): number | string | null => {
    let a = prod();
    while (t[i] === '+' || t[i] === '-') {
      const op = t[i++];
      const b = prod();
      if (typeof a !== 'number' || typeof b !== 'number') return null;
      a = op === '+' ? a + b : a - b;
    }
    return a;
  };
  const v = sum();
  return i === t.length ? v : null;
}

const fmt = (v: number | string) => (typeof v === 'number' ? String(Math.round(v * 1000) / 1000) : v);

/** Replaces every {expression} that can be evaluated with these variables. */
export function expandMacros(code: string, vars: MacroVars): string {
  return code.replace(/\{([^{}]+)\}/g, (all, e: string) => {
    const v = evalExpr(e.trim(), vars);
    return v === null ? all : fmt(v);
  });
}

/** The macros a hook can use (shown in the dialog). */
export const MACROS: Array<[string, string]> = [
  ['layer_num', 'layer number (1 = first layer)'],
  ['layer_index', 'layer index (0 = first layer)'],
  ['layer_z', 'print height of the layer (mm)'],
  ['prev_layer_z', 'height of the layer before'],
  ['layer_height', 'this layer’s thickness'],
  ['total_layers', 'number of layers'],
  ['max_layer_z', 'height of the last layer'],
  ['temp', 'nozzle temperature (current filament)'],
  ['bed_temp', 'bed temperature'],
  ['current_extruder', 'filament in use (0-based)'],
  ['previous_extruder', 'tool change: filament before'],
  ['next_extruder', 'tool change: filament after'],
  ['object_name', 'before / after object: its name'],
  ['fan', 'part fan percent'],
];

export interface CustomContext {
  temp: (tool: number) => number;
  bedTemp: number;
}

/**
 * Inserts the hooks. Layer-change code goes right after each `;LAYER:` line, at-height code at the
 * first layer printed at or above that height, tool-change code before every `Tn` (after the first
 * load). Object code runs once per object: before its first move and after its last one (`;MESH:`
 * blocks; `;MESH:NONMESH` is travel / skirt, not an object) — in one-at-a-time mode that is between objects.
 */
export function customGcodePass(text: string, spec: CustomGcodeSpec, ctx: CustomContext): { text: string; inserted: number } {
  const lines = text.split('\n');
  const zs = layerHeights(lines);
  // first line and end of the last block of every object
  const first = new Map<string, number>(), lastEnd = new Map<string, number>();
  if (spec.beforeObject?.trim() || spec.afterObject?.trim()) {
    let mesh: string | null = null;
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i]!;
      const endsBlock = l.startsWith(';MESH:') || l.startsWith(';LAYER:') || l.startsWith(';TIME_ELAPSED:');
      if (endsBlock && mesh && mesh !== 'NONMESH') lastEnd.set(mesh, i);
      if (l.startsWith(';MESH:')) {
        mesh = l.slice(6).trim();
        if (mesh !== 'NONMESH' && !first.has(mesh)) first.set(mesh, i);
      } else if (l.startsWith(';LAYER:') || l.startsWith(';TIME_ELAPSED:')) mesh = null;
    }
  }
  const afterAt = new Map<number, string[]>();
  for (const [name, i] of lastEnd) afterAt.set(i, [...(afterAt.get(i) ?? []), name]);
  const beforeAt = new Map<number, string>();
  for (const [name, i] of first) beforeAt.set(i, name);
  const out: string[] = [];
  let layer = -1, tool = 0, firstTool = true, inserted = 0, fan = 0;
  const done = new Set<number>();
  const base = (): MacroVars => {
    const z = zs[Math.max(0, layer)] ?? 0;
    const pz = layer > 0 ? zs[layer - 1] ?? 0 : 0;
    return {
      layer_num: layer + 1, layer_index: layer, layer_z: z, prev_layer_z: pz, layer_height: z - pz, total_layers: zs.length,
      max_layer_z: zs[zs.length - 1] ?? 0, temp: ctx.temp(tool), bed_temp: ctx.bedTemp, current_extruder: tool, fan,
    };
  };
  const emit = (code: string | undefined, vars: MacroVars, why: string) => {
    if (!code?.trim()) return;
    out.push(`; custom G-code: ${why}`, ...expandMacros(code.trim(), vars).split('\n'));
    inserted++;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    for (const name of afterAt.get(i) ?? []) emit(spec.afterObject, { ...base(), object_name: name }, `after ${name}`);
    if (line.startsWith(';LAYER:')) {
      layer++;
      out.push(line);
      emit(spec.layerChange, base(), 'layer change');
      const z = zs[layer] ?? 0;
      (spec.atZ ?? []).forEach((h, k) => {
        if (done.has(k) || z + 1e-6 < h.z) return;
        done.add(k);
        emit(h.gcode, base(), `at ${h.z} mm`);
      });
      continue;
    }
    if (beforeAt.has(i)) {
      out.push(line);
      const name = beforeAt.get(i)!;
      emit(spec.beforeObject, { ...base(), object_name: name }, `before ${name}`);
      continue;
    }
    const tm = /^T(\d+)\s*(;.*)?$/.exec(line);
    if (tm) {
      const next = Number(tm[1]);
      if (firstTool && layer < 0) { firstTool = false; tool = next; out.push(line); continue; }
      firstTool = false;
      if (next !== tool) emit(spec.toolChange, { ...base(), previous_extruder: tool, next_extruder: next }, `filament ${tool + 1} → ${next + 1}`);
      tool = next;
      out.push(line);
      continue;
    }
    const f = /^M106\b.*?\sS(\d+(?:\.\d+)?)/.exec(line);
    if (f) fan = Math.round((Number(f[1]) / 255) * 100);
    else if (/^M107\b/.test(line)) fan = 0;
    out.push(line);
  }
  return { text: out.join('\n'), inserted };
}
