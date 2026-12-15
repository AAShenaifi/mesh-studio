import { useEffect, useMemo, useRef, useState } from 'react';
import { SETTINGS } from '../slicer/settings/defs';
import { QUICK_TABS } from '../slicer/ui/quickSettings';
import { SettingRow } from '../slicer/ui/SettingRow';
import { usePreviewStack } from '../slicer/ui/usePreviewStack';
import { useSliceDialogs } from '../slicer/ui/dialogs';

/** Everyday words (English and Arabic) for settings, most useful first. */
const WORDS: Array<[string[], string[]]> = [
  [['brim', 'حافة', 'بريم', 'warping', 'corner lift', 'stick'], ['adhesion_type', 'brim_width', 'brim_line_count', 'brim_gap', 'brim_outside_only', 'support_brim_enable']],
  [['adhesion', 'bed adhesion', 'التصاق', 'skirt', 'raft'], ['adhesion_type', 'brim_width', 'skirt_line_count', 'skirt_gap', 'raft_margin', 'raft_airgap']],
  [['layer height', 'quality', 'resolution', 'جودة', 'ارتفاع الطبقة', 'طبقة'], ['layer_height', 'layer_height_0']],
  [['first layer', 'الطبقة الأولى'], ['layer_height_0', 'speed_layer_0', 'material_print_temperature_layer_0', 'material_bed_temperature_layer_0', 'initial_layer_line_width_factor']],
  [['infill', 'density', 'fill', 'حشو', 'تعبئة', 'كثافة'], ['infill_sparse_density', 'infill_pattern', 'infill_line_distance', 'infill_overlap']],
  [['wall', 'walls', 'perimeter', 'shell', 'جدار', 'جدران'], ['wall_line_count', 'wall_thickness', 'speed_wall_0', 'speed_wall_x']],
  [['top', 'bottom', 'solid layers', 'سطح'], ['top_layers', 'bottom_layers', 'top_bottom_pattern', 'ironing_enabled']],
  [['support', 'supports', 'overhang', 'دعم', 'دعامات'], ['support_enable', 'support_structure', 'support_type', 'support_angle', 'support_infill_rate', 'support_z_distance']],
  [['speed', 'fast', 'slow', 'سرعة'], ['speed_print', 'speed_wall_0', 'speed_infill', 'speed_topbottom', 'speed_travel', 'speed_layer_0']],
  [['acceleration', 'تسارع'], ['acceleration_print', 'acceleration_wall_0', 'acceleration_travel']],
  [['temperature', 'temp', 'heat', 'nozzle', 'حرارة'], ['material_print_temperature', 'material_print_temperature_layer_0', 'material_bed_temperature', 'material_bed_temperature_layer_0']],
  [['bed', 'bed temperature', 'سرير'], ['material_bed_temperature', 'material_bed_temperature_layer_0', 'adhesion_type']],
  [['retract', 'retraction', 'stringing', 'strings', 'خيوط', 'سحب'], ['retraction_enable', 'retraction_amount', 'retraction_speed', 'retraction_hop_enabled', 'retraction_combing', 'retraction_min_travel']],
  [['fan', 'cooling', 'تبريد', 'مروحة'], ['cool_fan_enabled', 'cool_fan_speed_min', 'cool_fan_speed_max', 'cool_min_layer_time']],
  [['seam', 'خط'], ['z_seam_type', 'z_seam_corner']],
  [['vase', 'spiral'], ['magic_spiralize', 'smooth_spiralized_contours']],
  [['flow', 'extrusion', 'under extrusion', 'over extrusion', 'تدفق'], ['material_flow', 'material_flow_layer_0']],
  [['z hop', 'hop', 'lift'], ['retraction_hop_enabled', 'retraction_hop']],
  [['prime tower', 'tower', 'wipe', 'برج'], ['prime_tower_enable', 'prime_tower_size', 'prime_tower_min_volume']],
  [['elephant foot', 'size', 'tolerance', 'accuracy', 'دقة', 'مقاس'], ['xy_offset', 'xy_offset_layer_0', 'hole_xy_offset']],
];
/** Settings that belong to the printer's profile: changing them from a search could break a print. */
const hidden = (k: string) => /^machine_|gcode|_code$|^extruder_|^material_diameter$|^center_object$|^mesh_position|^ms_/.test(k);
const tabOf = new Map<string, string>();
for (const t of QUICK_TABS) for (const k of t.keys) if (!tabOf.has(k)) tabOf.set(k, t.label);

const norm = (s: string) => s.toLowerCase().replace(/[_/-]+/g, ' ').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/\s+/g, ' ').trim();

export function findSettings(query: string, limit = 25): { keys: string[]; total: number } {
  const q = norm(query);
  if (!q) return { keys: [], total: 0 };
  const words = q.split(' ');
  const score = new Map<string, number>();
  const add = (k: string, n: number) => { if (SETTINGS.has(k) && !hidden(k)) score.set(k, Math.max(score.get(k) ?? 0, n)); };
  for (const [names, keys] of WORDS) {
    const hit = names.some((n) => norm(n) === q) ? 1000 : q.length >= 3 && names.some((n) => norm(n).startsWith(q)) ? 900 : 0;
    if (hit) keys.forEach((k, i) => add(k, hit - i));
  }
  for (const [k, d] of SETTINGS) {
    const label = norm(d.label), key = norm(k);
    const quick = tabOf.has(k) ? 50 : 0;
    if (label === q) add(k, 1100);
    else if (label.startsWith(q)) add(k, 700 + quick);
    else if (words.every((w) => label.includes(w))) add(k, 600 + quick);
    else if (words.every((w) => key.includes(w))) add(k, 500 + quick);
    else if (q.length >= 4 && words.every((w) => norm(`${d.label} ${d.description}`).includes(w))) add(k, 100 + quick);
  }
  const all = [...score].sort((a, b) => b[1] - a[1]).map(([k]) => k);
  return { keys: all.slice(0, limit), total: all.length };
}

/** Search bar pinned to the top of the slicer's side panel. */
export function SettingSearch({ onActive }: { onActive: (a: boolean) => void }) {
  const [q, setQ] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const stack = usePreviewStack();
  const { keys, total } = useMemo(() => findSettings(q), [q]);
  const active = !!q.trim();
  useEffect(() => onActive(active), [active, onActive]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest?.('[role=dialog]')) return;
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable;
      if ((e.key === '/' && !typing && !e.ctrlKey && !e.altKey && !e.metaKey) || (e.key.toLowerCase() === 'f' && e.ctrlKey && !e.shiftKey && !e.altKey)) {
        e.preventDefault();
        e.stopPropagation();
        input.current?.focus();
        input.current?.select();
      }
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, []);
  return (
    <>
      <div className="sticky top-0 z-10 border-b border-line bg-surface px-3.5 py-2">
        <div className="relative">
          <input
            ref={input}
            data-testid="slice-search"
            type="text"
            role="searchbox"
            dir="auto"
            aria-label="Search slicer settings"
            placeholder="Search settings: brim, infill, speed… ( / )"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Escape') return;
              e.stopPropagation();
              setQ('');
              input.current?.blur();
            }}
            className="w-full rounded-[8px] border border-line bg-surface-2 py-2 pl-3 pr-9 text-[13px] outline-none focus:border-accent-hi"
          />
          {active && <button type="button" aria-label="Clear search" data-testid="slice-search-clear" onClick={() => { setQ(''); input.current?.focus(); }} className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded px-2 py-0.5 text-muted hover:text-ink">✕</button>}
        </div>
      </div>
      {active && (
        <section className="px-3.5 py-2" data-testid="slice-search-results" aria-label="Search results">
          <div role="status" className="pb-1 text-[11.5px] text-muted">{total ? `${total} setting${total === 1 ? '' : 's'}${total > keys.length ? `, best ${keys.length} shown` : ''}` : 'Nothing found. Try another word.'}</div>
          {keys.map((k) => (
            <div key={k} className="border-b border-line py-0.5">
              <div className="text-[10.5px] text-faint">{tabOf.get(k) ?? SETTINGS.get(k)!.categoryLabel}{!stack.enabled(SETTINGS.get(k)!.settable_per_extruder ? 0 : -1, k) && ' · not used with the current settings'}</div>
              <SettingRow k={k} stack={stack} compact />
            </div>
          ))}
          <button type="button" className="mt-2 text-[12px] font-bold text-accent-soft hover:underline" onClick={() => useSliceDialogs.getState().open('all')}>All settings…</button>
        </section>
      )}
    </>
  );
}
