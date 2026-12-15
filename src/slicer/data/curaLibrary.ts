import type { Flavor, PrinterPreset } from './printers';

interface CuraEntry {
  id: string;
  name: string;
  manufacturer: string;
  o: Record<string, { default_value?: unknown; value?: string }>;
  e: Array<Record<string, { default_value?: unknown; value?: string }>>;
}

let cache: Promise<PrinterPreset[]> | null = null;

const num = (o: CuraEntry['o'], k: string, d: number) => {
  const v = o[k]?.default_value;
  return typeof v === 'number' ? v : d;
};

/** The classic Cura printer library (300+ machines), loaded on demand. */
export function loadCuraLibrary(): Promise<PrinterPreset[]> {
  cache ??= fetch('/slicer/cura-printers.json')
    .then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json() as Promise<CuraEntry[]>;
    })
    .then((list) =>
      list.map((c): PrinterPreset => {
        const o = c.o;
        const nozzle = num(c.e[0] ?? {}, 'machine_nozzle_size', num(o, 'machine_nozzle_size', 0.4));
        const flavor = (typeof o.machine_gcode_flavor?.default_value === 'string' ? o.machine_gcode_flavor.default_value : 'RepRap (Marlin/Sprinter)') as Flavor;
        const retract = num(o, 'retraction_amount', 6);
        return {
          id: c.id,
          brand: `${c.manufacturer} (Cura library)`,
          model: c.name,
          bed: [num(o, 'machine_width', 200), num(o, 'machine_depth', 200)],
          height: num(o, 'machine_height', 200),
          shape: o.machine_shape?.default_value === 'elliptic' ? 'elliptic' : 'rectangular',
          originCenter: o.machine_center_is_zero?.default_value === true,
          heatedBed: o.machine_heated_bed?.default_value !== false,
          flavor,
          firmware: flavor === 'Griffin' ? 'griffin' : flavor === 'RepRap (RepRap)' ? 'reprap' : 'marlin',
          kinematics: 'bedslinger',
          directDrive: retract < 3,
          nozzle,
          nozzles: [...new Set([0.25, 0.4, 0.6, 0.8, nozzle])].sort(),
          toolheads: Math.max(1, c.e.length || num(o, 'machine_extruder_count', 1)),
          speed: num(o, 'speed_print', 60),
          travel: 150,
          accel: num(o, 'machine_acceleration', 1000),
          maxFlow: 10,
          start: typeof o.machine_start_gcode?.default_value === 'string' ? o.machine_start_gcode.default_value : 'G28\nG92 E0\n',
          end: typeof o.machine_end_gcode?.default_value === 'string' ? o.machine_end_gcode.default_value : 'M104 S0\nM140 S0\nG28 X0\nM84\n',
          overrides: o,
          extruderOverrides: c.e,
        };
      }),
    );
  return cache;
}
