// The plate as editable text (JSON): places, sizes, roles and settings of every object, and the process settings.
import type { SceneObject, Vec3 } from '../scene/types';
import { useSceneStore } from '../store/useSceneStore';
import { SETTINGS } from './settings/defs';
import { presetsFor } from './data/process';
import { useSlicerStore } from './store';

const DEG = 180 / Math.PI;
const n = (v: number) => Math.round(v * 1e4) / 1e4;
const ROLES = ['normal', 'blocker', 'enforcer', 'modifier', 'notravel'] as const;
type Values = Record<string, number | string | boolean>;

export function plateText(): string {
  const s = useSlicerStore.getState();
  return JSON.stringify({
    objects: useSceneStore.getState().objects.map((o) => ({
      id: o.id, name: o.name, visible: o.visible,
      position: o.position.map(n), rotation: o.rotation.map((v) => n(v * DEG)), scale: o.scale.map(n),
      ...(o.role === 'negative' ? { role: 'negative' } : { role: o.slice?.role ?? 'normal' }),
      settings: o.slice?.settings ?? {},
    })),
    process: { preset: s.presetId, settings: s.user },
  }, null, 2);
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const only = (o: Record<string, unknown>, keys: string[], at: string) => { for (const k of Object.keys(o)) if (!keys.includes(k)) throw new Error(`${at}: "${k}" is not known. Use ${keys.join(', ')}.`); };

function vec(v: unknown, at: string, scale = false): Vec3 {
  if (!Array.isArray(v) || v.length !== 3 || v.some((x) => typeof x !== 'number' || !Number.isFinite(x) || Math.abs(x) > 1e5)) throw new Error(`${at} must be three numbers.`);
  if (scale && v.some((x) => Math.abs(x as number) < 1e-4)) throw new Error(`${at} cannot be 0.`);
  return [...v] as Vec3;
}
function settings(v: unknown, at: string): Values {
  if (!isObj(v)) throw new Error(`${at} must look like { "wall_line_count": 3 }.`);
  for (const [k, x] of Object.entries(v)) {
    // start and end sequences are safety-relevant and belong to the printer, not to a plate
    if (/^machine_|gcode|_code$/.test(k)) throw new Error(`${at}: "${k}" is a printer setting. Change it under Printer.`);
    const d = SETTINGS.get(k);
    if (!d && !k.startsWith('ms_')) throw new Error(`${at}: there is no setting "${k}".`);
    if (typeof x !== 'number' && typeof x !== 'string' && typeof x !== 'boolean') throw new Error(`${at}: "${k}" must be a number, text, true or false.`);
    if (typeof x === 'number' && !Number.isFinite(x)) throw new Error(`${at}: "${k}" is not a number.`);
    const options = (d as { options?: Record<string, unknown> } | undefined)?.options;
    if (options && typeof x === 'string' && !(x in options)) throw new Error(`${at}: "${k}" must be one of ${Object.keys(options).join(', ')}.`);
  }
  return v as Values;
}

/** Checks the whole text before changing anything. Returns what will change. */
export function readPlateText(text: string): { objects: SceneObject[]; process: { preset: string; settings: Values } | null; changes: string[] } {
  let j: unknown;
  try { j = JSON.parse(text); } catch (e) { throw new Error(`Not valid text: ${e instanceof Error ? e.message : String(e)}`); }
  if (!isObj(j)) throw new Error('The text must start with { and end with }.');
  only(j, ['objects', 'process'], 'The plate');
  const now = useSceneStore.getState().objects;
  const byId = new Map(now.map((o) => [o.id, o]));
  const changes: string[] = [];
  const seen = new Set<string>();
  if (j.objects !== undefined && !Array.isArray(j.objects)) throw new Error('"objects" must be a list.');
  const list = (j.objects as unknown[] | undefined) ?? null;
  const next = new Map<string, SceneObject>();
  (list ?? []).forEach((raw, i) => {
    const at = `Object ${i + 1}`;
    if (!isObj(raw)) throw new Error(`${at} must be inside { }.`);
    only(raw, ['id', 'name', 'visible', 'position', 'rotation', 'scale', 'role', 'settings'], at);
    const o = typeof raw.id === 'string' ? byId.get(raw.id) : undefined;
    if (!o) throw new Error(`${at}: the id is not on the plate. New objects cannot be made here.`);
    if (seen.has(o.id)) throw new Error(`${at}: this id is used twice.`);
    seen.add(o.id);
    const p: SceneObject = { ...o };
    const what: string[] = [];
    const diff = (a: readonly number[], b: readonly number[]) => a.some((v, k) => Math.abs(v - b[k]!) > 1e-4);
    if (raw.name !== undefined) { if (typeof raw.name !== 'string' || !raw.name.trim()) throw new Error(`${at}: the name is empty.`); if (raw.name !== o.name) { p.name = raw.name.slice(0, 200); what.push('name'); } }
    if (raw.visible !== undefined) { if (typeof raw.visible !== 'boolean') throw new Error(`${at}: visible must be true or false.`); if (raw.visible !== o.visible) { p.visible = raw.visible; what.push(raw.visible ? 'shown' : 'hidden'); } }
    if (raw.position !== undefined) { const v = vec(raw.position, `${at}: position`); if (diff(v, o.position)) { p.position = v; what.push('position'); } }
    if (raw.rotation !== undefined) { const v = vec(raw.rotation, `${at}: rotation`); if (diff(v, o.rotation.map((x) => x * DEG))) { p.rotation = v.map((x) => x / DEG) as Vec3; what.push('rotation'); } }
    if (raw.scale !== undefined) { const v = vec(raw.scale, `${at}: scale`, true); if (diff(v, o.scale)) { p.scale = v; what.push('scale'); } }
    if (raw.role !== undefined) {
      if (raw.role !== 'negative' && !ROLES.includes(raw.role as 'normal')) throw new Error(`${at}: role must be one of negative, ${ROLES.join(', ')}.`);
      const old = o.role === 'negative' ? 'negative' : o.slice?.role ?? 'normal';
      if (raw.role !== old) {
        if (raw.role === 'negative') p.role = 'negative';
        else { delete p.role; p.slice = { ...p.slice, role: raw.role as 'normal' }; }
        what.push('role');
      }
    }
    if (raw.settings !== undefined) { const v = settings(raw.settings, at); if (JSON.stringify(v) !== JSON.stringify(o.slice?.settings ?? {})) { p.slice = { ...p.slice, settings: v }; what.push('settings'); } }
    if (what.length) changes.push(`${o.name}: ${what.join(', ')}`);
    next.set(o.id, what.length ? p : o);
  });
  let process: { preset: string; settings: Values } | null = null;
  if (j.process !== undefined) {
    if (!isObj(j.process)) throw new Error('"process" must be inside { }.');
    only(j.process, ['preset', 'settings'], 'process');
    const s = useSlicerStore.getState();
    const preset = j.process.preset ?? s.presetId;
    if (typeof preset !== 'string' || !presetsFor(s.nozzle).some((p) => p.id === preset)) throw new Error(`process: preset must be one of ${presetsFor(s.nozzle).map((p) => p.id).join(', ')}.`);
    const v = j.process.settings === undefined ? (s.user as Values) : settings(j.process.settings, 'process');
    if (preset !== s.presetId) changes.push(`Process preset: ${preset}`);
    if (JSON.stringify(v) !== JSON.stringify(s.user)) changes.push('Process settings');
    process = { preset, settings: v };
  }
  // objects left out of the text stay as they are: a slip here must not delete models
  return { objects: now.map((o) => next.get(o.id) ?? o), process, changes };
}

export function applyPlateText(text: string): string[] {
  const r = readPlateText(text);
  const objects = useSceneStore.getState().objects;
  if (r.objects.some((o, i) => o !== objects[i])) useSceneStore.getState().apply('Edit plate as text', { objects: r.objects });
  if (r.process && r.changes.some((c) => c.startsWith('Process'))) useSlicerStore.getState().set({ presetId: r.process.preset, user: r.process.settings as never });
  if (r.changes.length) useSlicerStore.setState({ stale: !!useSlicerStore.getState().result });
  return r.changes;
}
