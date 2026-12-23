/**
 * Values the Bambu Lab P2S start, end and filament-change G-code needs (src/slicer/data/printers.ts,
 * BAMBU_P2S_*). They stand in for Bambu Studio placeholders that have no Cura setting: the filament
 * type as Bambu names it, the air-duct mode, clog / air-printing detection, the Textured PEI Z trim
 * and the park height after the print. Reference: Bambu Studio resources/profiles/BBL/machine,
 * "Bambu Lab P2S 0.4 nozzle template *" (machine_start 2026/10/20, end 2026/07/29, change 2026/05/15).
 */

/** Filament area for 1.75 mm filament (Bambu Studio divides volumetric speeds by 2.4053). */
const AREA = 2.4053;

/** Mesh Studio material type → Bambu filament_type (the firmware matches these names). */
export function bambuType(t: string): string {
  const u = (t || '').trim().toUpperCase();
  if (u === 'PET-G') return 'PETG';
  return u || 'PLA';
}

/** Bambu Studio's min_vitrification_temperature <= 50 °C: PLA family, TPU and PVA (cooling air-duct mode). */
export function lowVitrification(type: string): boolean {
  const t = bambuType(type);
  return t.startsWith('PLA') || t === 'TPU' || t === 'PVA';
}

/**
 * The "set airduct mode" block of the P2S start G-code. Bambu decides by the chamber temperature and the
 * lowest vitrification temperature of all filaments in the print; here: any filament that wants a warm
 * chamber (>= 40 °C) → heating mode, otherwise cooling mode as soon as one filament is PLA / TPU / PVA
 * (the lowest vitrification temperature is then <= 50 °C).
 */
export function airductBlock(types: string[], chamber: number): string {
  if (chamber >= 40) {
    return [
      'M145 P1 ; air duct: heating mode',
      'M106 P2 S255 ; filter fan on',
      'M622.1 S0',
      'M1002 judge_flag ventobox_replace_aux1_fan_flag',
      'M622 J0',
      'M106 P10 S0 ; left aux fan off',
      'M623',
    ].join('\n');
  }
  if (types.some(lowVitrification)) {
    return [
      'M145 P0 ; air duct: cooling mode',
      'M106 P2 S255 ; aux fan on for cooling',
      'M106 P3 S127 ; chamber fan on for cooling',
      'M1002 gcode_claim_action : 29',
      'M191 S0 ; wait for chamber temp',
      'M106 P2 S102 ; chamber cooling fan',
      'M622.1 S0',
      'M1002 judge_flag ventobox_replace_aux1_fan_flag',
      'M622 J0',
      'M106 P10 S0 ; left aux fan off',
      'M623',
      'M142 P6 R30 S40 U0.3 V0.8 ; PLA / TPU exhaust chamber autocooling',
    ].join('\n');
  }
  return [
    'M145 P1 ; air duct: heating mode',
    'M106 P2 S127 ; filter fan 50 %',
    'M142 P6 R30 S40 U0.3 V0.8 ; exhaust chamber autocooling',
  ].join('\n');
}

/** Clog and air-printing detection lines for a filament (P2S start and change G-code). */
export function detectLines(type: string, nozzle: number): string {
  const t = bambuType(type);
  const clog = t === 'TPU' || t === 'PLA' || t === 'PETG'
    ? `M1015.3 S1 H${nozzle} ; clog detection on (TPU, PLA, PETG)`
    : 'M1015.3 S0 ; clog detection off';
  const air = t === 'PLA' || t === 'PETG' || t === 'PLA-CF' || t === 'PETG-CF'
    ? `M1015.4 S1 K1 H${nozzle} ; air printing detection on`
    : `M1015.4 S0 K0 H${nozzle} ; air printing detection off`;
  return `${clog}\n${air}`;
}

/** Nozzle Z trim after levelling: Textured PEI is homed on the top of its texture (Bambu P2S start G-code). */
export function zTrim(plate: string, bedTemp: number): string {
  const textured = /textured pei/i.test(plate || '');
  // Smooth plates below 90 °C: -0.02 instead of Bambu's 0.03, the user's tuned start G-code (PLA kept lifting on their carbon-pattern plate).
  const z = bedTemp > 89 ? (textured ? -0.02 : 0.0) : textured ? 0.01 : -0.02;
  return `G29.1 Z${z.toFixed(2)}${textured ? ' ; Textured PEI Plate' : ''}`;
}

/** Feed rates derived from a filament's max volumetric speed (mm³/s), as in Bambu Studio's templates. */
export function flowFeeds(maxFlow: number): { flush: string; cali: string; loadLine: string } {
  const v = Number.isFinite(maxFlow) && maxFlow > 0 ? maxFlow : 12;
  return {
    flush: ((v / AREA) * 60).toFixed(4), // M620.10 F: flush speed, mm/min of filament
    cali: (v / 2.4).toFixed(4), // M983.3 F: dynamic extrusion compensation calibration
    loadLine: (v / 2 / AREA).toFixed(4), // G130 F: nozzle load line
  };
}

/**
 * Heights in the P2S end G-code from the top of the print: lower the bed a little, then park it lower the
 * lower the print is (Bambu: max_layer_z + 80 - max_layer_z / 2 below half height, else + 4; never past 256).
 */
export function endHeights(maxZ: number, machineHeight = 256): Record<string, string> {
  const top = Math.max(0, maxZ);
  const cap = (z: number) => Math.min(machineHeight, z).toFixed(2);
  const park = 80 - top / 2 > 0 ? top + 80 - top / 2 : top + 4;
  const parked = park < machineHeight;
  return {
    end_lift_small: cap(top + 0.4),
    end_lift: cap(top + 10),
    end_park: cap(park),
    end_park_settle: parked ? cap(park - 2) : cap(machineHeight),
  };
}

/**
 * Bed levelling area for G29 A1 / A2: the first layer's extrusions (seg: x0 y0 z0 x1 y1 z1 per segment, first layer =
 * segments from..to) plus 1.8 mm on every side, inside the plate. Bambu Studio levels first_layer_print_min / _size,
 * which a P2S file from Bambu Studio 2.9.2 shows to be the same box. The whole plate when there is no first layer.
 */
export function levelBox(seg: Float32Array | undefined, from: number, to: number, bedX = 256, bedY = 256): string {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  if (seg) {
    for (let i = Math.max(0, from); i < Math.min(to, seg.length / 6); i++) {
      const o = i * 6;
      x0 = Math.min(x0, seg[o]!, seg[o + 3]!); x1 = Math.max(x1, seg[o]!, seg[o + 3]!);
      y0 = Math.min(y0, seg[o + 1]!, seg[o + 4]!); y1 = Math.max(y1, seg[o + 1]!, seg[o + 4]!);
    }
  }
  if (!(x1 > x0 && y1 > y0)) return `X0 Y0 I${bedX} J${bedY}`;
  const n = (v: number) => String(Number(v.toFixed(4)));
  const ax = Math.max(0, x0 - 1.8), ay = Math.max(0, y0 - 1.8);
  const bx = Math.min(bedX, x1 + 1.8), by = Math.min(bedY, y1 + 1.8);
  return `X${n(ax)} Y${n(ay)} I${n(bx - ax)} J${n(by - ay)}`;
}
