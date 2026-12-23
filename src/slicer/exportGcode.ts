import { finishW50 } from '../w50/finish';
import { w50Mode } from '../w50/modes';
import JSZip from 'jszip';
import { BAMBU_P2S_CONFIG } from './bambuP2SConfig';
import BAMBU_P2S_PROJECT from './bambuP2SProject.json';
import { saveBlob } from '../features/export/writers';
import { useSlicerStore, type SliceResult } from './store';
import { actionCode } from './gcode/postprocess';
import { thumbnailSource } from './slice';
import { filamentDiameter, useSpools } from './spools';

/** Takes the job's filament off the assigned spools (once per sliced result) when auto-deduct is on. */
export function deductSpools(r: SliceResult, why: string) {
  const sp = useSpools.getState();
  return sp.autoDeduct ? sp.deduct(r, why) : [];
}

/** The G-code with the layer actions (pauses, filament changes, custom code) inserted. */
export function finalGcode(r: SliceResult): string {
  const g = withActions(r);
  return r.printer.id === 'bcn3d-w50' ? finishW50(g, w50Mode(), [r.slots[0]?.material ?? '', r.slots[1]?.material ?? ''], Number(r.stack.get(0, 'machine_nozzle_size')), [0, 1].map((e) => Number(r.stack.get(e, 'material_print_temperature_layer_0')))) : g;
}

function withActions(r: SliceResult): string {
  const actions = useSlicerStore.getState().layerActions;
  if (!actions.length) return r.gcode;
  const lines = r.gcode.split('\n');
  const out: string[] = [];
  for (const line of lines) {
    out.push(line);
    if (line.startsWith(';LAYER:')) {
      const layer = parseInt(line.slice(7), 10);
      for (const a of actions) if (a.layer === layer) out.push(...actionCode(r.printer.firmware, a, layer, r.printer.id).split('\n'));
    }
  }
  return out.join('\n');
}

export async function exportGcode(r: SliceResult) {
  if ((await saveBlob(`${r.fileName}.gcode`, finalGcode(r), 'text/x-gcode')).status === 'saved') deductSpools(r, 'exported');
}

async function md5Hex(text: string): Promise<string> {
  // Bambu firmware checks an MD5 of the G-code; SubtleCrypto has no MD5, so this is a small implementation.
  const bytes = new TextEncoder().encode(text);
  const K = new Uint32Array(64), S = [7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21];
  for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0;
  const len = bytes.length;
  const padded = new Uint8Array(((len + 8) >> 6) * 64 + 64);
  padded.set(bytes);
  padded[len] = 0x80;
  const dv = new DataView(padded.buffer);
  dv.setUint32(padded.length - 8, (len * 8) >>> 0, true);
  dv.setUint32(padded.length - 4, Math.floor((len * 8) / 2 ** 32), true);
  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  for (let off = 0; off < padded.length; off += 64) {
    let A = a0, B = b0, C = c0, D = d0;
    for (let i = 0; i < 64; i++) {
      let F: number, g: number;
      if (i < 16) { F = (B & C) | (~B & D); g = i; }
      else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }
      else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; }
      else { F = C ^ (B | ~D); g = (7 * i) % 16; }
      F = (F + A + K[i]! + dv.getUint32(off + g * 4, true)) >>> 0;
      A = D; D = C; C = B;
      B = (B + ((F << S[i]!) | (F >>> (32 - S[i]!)))) >>> 0;
    }
    a0 = (a0 + A) >>> 0; b0 = (b0 + B) >>> 0; c0 = (c0 + C) >>> 0; d0 = (d0 + D) >>> 0;
  }
  const hex = (n: number) => Array.from({ length: 4 }, (_, i) => ((n >>> (i * 8)) & 0xff).toString(16).padStart(2, '0')).join('');
  return (hex(a0) + hex(b0) + hex(c0) + hex(d0)).toUpperCase();
}

const BAMBU_MODEL_ID: Record<string, { id: string; name: string; nozzleType: 'hardened_steel' | 'stainless_steel' }> = {
  'bambu-x1c': { id: 'BL-P001', name: 'Bambu Lab X1 Carbon', nozzleType: 'hardened_steel' },
  'bambu-x1e': { id: 'C13', name: 'Bambu Lab X1E', nozzleType: 'hardened_steel' },
  'bambu-p1p': { id: 'C11', name: 'Bambu Lab P1P', nozzleType: 'stainless_steel' },
  'bambu-p1s': { id: 'C12', name: 'Bambu Lab P1S', nozzleType: 'stainless_steel' },
  'bambu-p2s': { id: 'N7', name: 'Bambu Lab P2S', nozzleType: 'hardened_steel' },
  'bambu-a1': { id: 'N2S', name: 'Bambu Lab A1', nozzleType: 'stainless_steel' },
  'bambu-a1mini': { id: 'N1', name: 'Bambu Lab A1 mini', nozzleType: 'stainless_steel' },
  'bambu-h2d': { id: 'O1D', name: 'Bambu Lab H2D', nozzleType: 'hardened_steel' },
  'bambu-h2s': { id: 'O1S', name: 'Bambu Lab H2S', nozzleType: 'hardened_steel' },
};

function bambuTrayInfoIdx(matType: string): string {
  const t = (matType || 'PLA').toUpperCase();
  if (t.includes('PETG') || t.includes('PET-G')) return 'GFG99';
  if (t.includes('ABS')) return 'GFB99';
  if (t.includes('ASA')) return 'GFB98';
  if (t.includes('TPU')) return 'GFU99';
  if (t.includes('PA') || t.includes('NYLON')) return 'GFN99';
  if (t.includes('PC')) return 'GFC99';
  if (t.includes('PVA') || t.includes('BVOH')) return 'GFS99';
  return 'GFL99';
}

function bambuBedType(plateName: string): string {
  const s = (plateName || '').toLowerCase();
  if (s.includes('cool')) return 'Cool Plate';
  if (s.includes('engineering')) return 'Engineering Plate';
  if (s.includes('high') || s.includes('smooth')) return 'High Temp Plate';
  return 'Textured PEI Plate';
}

function fmtBambuTime(sec: number): string {
  const s = Math.max(1, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  return h > 0 ? `${h}h ${m}m ${rem}s` : m > 0 ? `${m}m ${rem}s` : `${rem}s`;
}

/**
 * Bambu-style sliced 3MF (".gcode.3mf"): full Bambu Studio OPC package with
 * printer_model_id, slice_info.config, project_settings.config, model_settings.config,
 * plate_1.json, thumbnails (plate_1/small/top/pick), Bambu header block, and MD5.
 */
export async function exportGcode3mf(r: SliceResult) {
  if ((await saveBlob(`${r.fileName}.gcode.3mf`, await buildGcode3mf(r), 'application/vnd.ms-package.3dmanufacturing-3dmodel+xml')).status === 'saved') deductSpools(r, 'exported');
}

/** The sliced 3MF as a blob (export, or upload to a Bambu printer). */
export async function buildGcode3mf(r: SliceResult): Promise<Blob> {
  const zip = new JSZip();
  const modelMeta = BAMBU_MODEL_ID[r.printer.id] ?? { id: 'BL-P001', name: `Bambu Lab ${r.printer.model}`, nozzleType: 'hardened_steel' as const };
  const nozzle = Number(r.stack.get(0, 'machine_nozzle_size')) || r.printer.nozzle || 0.4;
  const nozzleType = modelMeta.nozzleType;
  const nozzleHrc = nozzleType === 'hardened_steel' ? '55' : '0';
  const bedType = bambuBedType(useSlicerStore.getState().plate);
  const p = r.parsed;
  const layerCount = Math.max(1, p.layerZ.length);

  const slotCount = Math.max(1, p.filament.length);
  const slotInfos = r.slots.slice(0, slotCount).map((s, i) => {
    const mat = r.materials.find((m) => m.id === s.material);
    const usedMm = p.filament[i] ?? 0;
    const usedM = usedMm / 1000;
    const usedG = (usedMm * Math.PI * (filamentDiameter(r.stack, i) / 2) ** 2 * (mat?.density ?? 1.24)) / 1000;
    return {
      id: i + 1,
      type: mat?.type ?? 'PLA',
      color: s.color.toUpperCase(),
      usedM,
      usedG,
      nozzleTemp: Number(r.stack.get(i, 'material_print_temperature')) || mat?.nozzle || 220,
      bedTemp: Number(r.stack.get(i, 'material_bed_temperature')) || mat?.bed || 55,
    };
  });
  const totalWeightG = slotInfos.reduce((a, f) => a + f.usedG, 0);
  const totalLengthM = slotInfos.reduce((a, f) => a + f.usedM, 0);

  // Prepend Bambu Studio's HEADER_BLOCK and CONFIG_BLOCK so Bambu touchscreen shows
  // ETA, layers, weight, matching hardened/stainless nozzle_type, and enables AMS manual mapping.
  let baseGcode = finalGcode(r);
  if (!/\bM620\s+M\b/.test(baseGcode) && /\bM620\s+S\d+A\b/.test(baseGcode)) {
    baseGcode = baseGcode.replace(/\bM620\s+S(\d+)A\b/, 'M620 M ; enable AMS manual mapping\nM620 S$1A');
  }
  const bambuHeader = [
    '; HEADER_BLOCK_START',
    '; BambuStudio 01.10.01.50 (Mesh Studio 3.0)',
    `; model printing time: ${fmtBambuTime(r.printTime)}; total estimated time: ${fmtBambuTime(r.printTime)}`,
    `; total layer number: ${layerCount}`,
    `; total filament length [mm] : ${(totalLengthM * 1000).toFixed(2)}`,
    `; total filament weight [g] : ${totalWeightG.toFixed(2)}`,
    `; filament_type = ${slotInfos.map((f) => f.type).join(';')}`,
    `; nozzle_diameter = ${nozzle}`,
    `; nozzle_type = ${nozzleType}`,
    `; printer_model = ${modelMeta.name}`,
    `; max_z_height: ${(p.bounds[5] || 0).toFixed(2)}`,
    `; filament: ${slotInfos.map((f) => f.id).join(',')}`,
    '; HEADER_BLOCK_END',
    '',
    '',
  ].join('\n');
  const known: Record<string, string> = {
    curr_bed_type: bedType,
    filament_colour: slotInfos.map((f) => f.color).join(';'),
    filament_type: slotInfos.map((f) => f.type).join(';'),
    layer_height: String(r.stack.get(-1, 'layer_height') ?? 0.2),
    nozzle_diameter: String(nozzle),
    nozzle_hrc: nozzleHrc,
    nozzle_type: nozzleType,
    printer_model: modelMeta.name,
    printer_settings_id: `${modelMeta.name} ${nozzle} nozzle`,
  };
  let configLines: string[];
  if (modelMeta.name === 'Bambu Lab P2S') {
    // Bambu Studio only previews a file whose CONFIG_BLOCK has a full settings list (about 80+ keys).
    const n = slotInfos.length;
    const perFilament = (v: string) => Array(n).fill(v).join(';');
    const cfg: Record<string, string> = {};
    for (const [k, v] of Object.entries(BAMBU_P2S_CONFIG)) {
      cfg[k] = n > 1 && /^filament_|^nozzle_temperature|_plate_temp|^fan_|_fan_speed$|^slow_down|^overhang_fan/.test(k) && !/[;,]/.test(v) ? perFilament(v) : v;
    }
    Object.assign(cfg, known, {
      layer_height: known.layer_height,
      initial_layer_print_height: String(r.stack.get(-1, 'layer_height_0') ?? cfg.initial_layer_print_height ?? 0.2),
      nozzle_temperature: slotInfos.map((f) => f.nozzleTemp).join(';'),
      nozzle_temperature_initial_layer: slotInfos.map((f) => f.nozzleTemp).join(';'),
      hot_plate_temp: slotInfos.map((f) => f.bedTemp).join(';'),
      hot_plate_temp_initial_layer: slotInfos.map((f) => f.bedTemp).join(';'),
      textured_plate_temp: slotInfos.map((f) => f.bedTemp).join(';'),
      textured_plate_temp_initial_layer: slotInfos.map((f) => f.bedTemp).join(';'),
      filament_diameter: slotInfos.map((_, i) => filamentDiameter(r.stack, i)).join(';'),
      filament_density: slotInfos.map((_, i) => r.materials.find((m) => m.id === r.slots[i]?.material)?.density ?? 1.24).join(';'),
      filament_ids: slotInfos.map((f) => bambuTrayInfoIdx(f.type)).join(';'),
      filament_self_index: slotInfos.map((f) => f.id).join(';'),
      filament_map: slotInfos.map(() => 1).join(';'),
      filament_settings_id: slotInfos.map((f) => `"Mesh Studio ${f.type}"`).join(';'),
    });
    configLines = Object.entries(cfg).map(([k, v]) => `; ${k} = ${v}`);
  } else {
    configLines = Object.entries(known).map(([k, v]) => `; ${k} = ${v}`);
  }
  const bambuConfig = [
    '; CONFIG_BLOCK_START',
    ...configLines,
    '; CONFIG_BLOCK_END',
    '',
    '; EXECUTABLE_BLOCK_START',
    '',
  ].join('\n');
  // Same block order as Bambu Studio: header, config, executable. A file that already has them is kept as it is.
  const gcode = baseGcode.startsWith('; HEADER_BLOCK_START') ? baseGcode : `${bambuHeader}${bambuConfig}${baseGcode}\n; EXECUTABLE_BLOCK_END\n`;
  const md5 = await md5Hex(gcode);

  zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
 <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
 <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
 <Default Extension="png" ContentType="image/png"/>
 <Default Extension="gcode" ContentType="text/x.gcode"/>
 <Default Extension="config" ContentType="text/xml"/>
 <Default Extension="json" ContentType="application/json"/>
 <Default Extension="md5" ContentType="text/plain"/>
</Types>`);

  zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
 <Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>
 <Relationship Target="/Metadata/plate_1.png" Id="rel-2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/thumbnail"/>
 <Relationship Target="/Metadata/plate_1.png" Id="rel-4" Type="http://schemas.bambulab.com/package/2021/cover-thumbnail-middle"/>
 <Relationship Target="/Metadata/plate_1_small.png" Id="rel-5" Type="http://schemas.bambulab.com/package/2021/cover-thumbnail-small"/>
</Relationships>`);

  zip.file('Metadata/_rels/model_settings.config.rels', `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
 <Relationship Target="/Metadata/plate_1.gcode" Id="rel-1" Type="http://schemas.bambulab.com/package/2021/gcode"/>
</Relationships>`);

  zip.file('3D/3dmodel.model', `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:BambuStudio="http://schemas.bambulab.com/package/2021">
 <metadata name="Application">BambuStudio-01.10.01.50</metadata>
 <metadata name="BambuStudio:3mfVersion">1</metadata>
 <metadata name="Title">${r.fileName.replace(/[<>&"']/g, '_')}</metadata>
 <resources/>
 <build/>
</model>`);

  zip.file('Metadata/plate_1.gcode', gcode);
  zip.file('Metadata/plate_1.gcode.md5', md5);

  const pngLarge = thumbnailSource.capture?.(512, 512);
  const pngSmall = thumbnailSource.capture?.(128, 128) ?? pngLarge;
  if (pngLarge) {
    zip.file('Metadata/plate_1.png', pngLarge, { base64: true });
    zip.file('Metadata/top_1.png', pngLarge, { base64: true });
    zip.file('Metadata/pick_1.png', pngLarge, { base64: true });
  }
  if (pngSmall) {
    zip.file('Metadata/plate_1_small.png', pngSmall, { base64: true });
  }

  const filamentsXml = slotInfos
    .map(
      (f) =>
        `    <filament id="${f.id}" tray_info_idx="${bambuTrayInfoIdx(f.type)}" type="${f.type}" color="${f.color}" used_m="${f.usedM.toFixed(2)}" used_g="${f.usedG.toFixed(2)}" />`,
    )
    .join('\n');

  zip.file('Metadata/slice_info.config', `<?xml version="1.0" encoding="UTF-8"?>
<config>
  <header>
    <header_item key="X-BBL-Client-Type" value="slicer"/>
    <header_item key="X-BBL-Client-Version" value="01.10.01.50"/>
  </header>
  <plate>
    <metadata key="index" value="1"/>
    <metadata key="printer_model_id" value="${modelMeta.id}"/>
    <metadata key="nozzle_diameters" value="${nozzle}"/>
    <metadata key="nozzle_type" value="${nozzleType}"/>
    <metadata key="prediction" value="${Math.round(r.printTime)}"/>
    <metadata key="weight" value="${totalWeightG.toFixed(2)}"/>
    <metadata key="outside" value="false"/>
    <metadata key="support_used" value="${String(Boolean(r.stack.get(-1, 'support_enable')))}"/>
    <metadata key="label_object_enabled" value="false"/>
    <metadata key="gcode_file" value="Metadata/plate_1.gcode"/>
    <metadata key="thumbnail_file" value="Metadata/plate_1.png"/>
    <metadata key="top_file" value="Metadata/top_1.png"/>
    <metadata key="pick_file" value="Metadata/pick_1.png"/>
${filamentsXml}
  </plate>
</config>`);

  zip.file('Metadata/model_settings.config', `<?xml version="1.0" encoding="UTF-8"?>
<config>
  <plate>
    <metadata key="plater_id" value="1"/>
    <metadata key="plater_name" value="${r.fileName.replace(/[<>&"']/g, '_')}"/>
    <metadata key="locked" value="false"/>
    <metadata key="gcode_file" value="Metadata/plate_1.gcode"/>
    <metadata key="thumbnail_file" value="Metadata/plate_1.png"/>
    <metadata key="top_file" value="Metadata/top_1.png"/>
    <metadata key="pick_file" value="Metadata/pick_1.png"/>
    <metadata key="pattern_bbox_file" value="Metadata/plate_1.json"/>
  </plate>
</config>`);

  zip.file(
    'Metadata/plate_1.json',
    JSON.stringify(
      {
        bbox_all: Number.isFinite(p.bounds[0]) ? [p.bounds[0], p.bounds[1], p.bounds[3], p.bounds[4]] : [0, 0, r.printer.bed[0], r.printer.bed[1]],
        bbox_objects: [],
        bed_type: bedType,
        filament_colors: slotInfos.map((f) => f.color),
        filament_ids: slotInfos.map((f) => f.id - 1),
        first_extruder: 0,
        is_seq_print: false,
        nozzle_diameter: nozzle,
        version: 2,
      },
      null,
      2,
    ),
  );

  // P2S: Bambu Studio's full project settings (system preset names) so it opens the file without the
  // "Customized Preset" warning; Mesh Studio's own values go over it.
  if (modelMeta.name === 'Bambu Lab P2S') {
    const n = slotInfos.length;
    const ps: Record<string, unknown> = JSON.parse(JSON.stringify(BAMBU_P2S_PROJECT));
    for (const [k, v] of Object.entries(ps)) {
      if (n > 1 && Array.isArray(v) && v.length === 1 && /^filament_|_plate_temp/.test(k)) ps[k] = Array(n).fill(v[0]);
    }
    const presetFor = (t: string) => (t === 'PLA' ? 'Bambu PLA Basic @BBL P2S' : t === 'PETG' ? 'Bambu PETG HF @BBL P2S' : t === 'ABS' ? 'Bambu ABS @BBL P2S' : t === 'TPU' ? 'Bambu TPU 95A HF @BBL P2S' : 'Bambu PLA Basic @BBL P2S');
    const bed = slotInfos.map((f) => String(f.bedTemp));
    Object.assign(ps, {
      curr_bed_type: bedType,
      filament_colour: slotInfos.map((f) => f.color),
      filament_type: slotInfos.map((f) => f.type),
      filament_ids: slotInfos.map((f) => bambuTrayInfoIdx(f.type)),
      filament_settings_id: slotInfos.map((f) => presetFor(f.type)),
      filament_density: slotInfos.map((_, i) => String(r.materials.find((m) => m.id === r.slots[i]?.material)?.density ?? 1.24)),
      filament_diameter: slotInfos.map((_, i) => String(filamentDiameter(r.stack, i))),
      hot_plate_temp: bed,
      hot_plate_temp_initial_layer: bed,
      textured_plate_temp: bed,
      textured_plate_temp_initial_layer: bed,
      layer_height: String(r.stack.get(-1, 'layer_height') ?? 0.2),
      nozzle_diameter: [String(nozzle)],
      nozzle_type: nozzleType,
    });
    zip.file('Metadata/project_settings.config', JSON.stringify(ps, null, 4));
  } else zip.file(
    'Metadata/project_settings.config',
    JSON.stringify(
      {
        curr_bed_type: bedType,
        filament_colour: slotInfos.map((f) => f.color),
        filament_type: slotInfos.map((f) => f.type),
        hot_plate_temp: slotInfos.map((f) => String(f.bedTemp)),
        nozzle_diameter: [String(nozzle)],
        nozzle_hrc: nozzleHrc,
        nozzle_type: nozzleType,
        nozzle_temperature: slotInfos.map((f) => String(f.nozzleTemp)),
        printer_model: modelMeta.name,
        printer_settings_id: `${modelMeta.name} ${nozzle} nozzle`,
        layer_height: String(r.stack.get(-1, 'layer_height') ?? 0.2),
      },
      null,
      2,
    ),
  );

  // Bambu Studio crashes (access violation) on a .gcode.3mf whose parts are stored in another order,
  // e.g. with _rels/.rels second and the G-code before the settings. Store them in the order Bambu
  // Studio itself writes them.
  const order = [
    '[Content_Types].xml',
    'Metadata/plate_1.png',
    'Metadata/plate_1_small.png',
    'Metadata/top_1.png',
    'Metadata/pick_1.png',
    'Metadata/plate_1.json',
    '3D/3dmodel.model',
    'Metadata/project_settings.config',
    'Metadata/plate_1.gcode.md5',
    'Metadata/plate_1.gcode',
    'Metadata/_rels/model_settings.config.rels',
    'Metadata/model_settings.config',
    'Metadata/slice_info.config',
    '_rels/.rels',
  ];
  const ordered = new JSZip();
  const names = Object.keys(zip.files).filter((n) => !zip.files[n]?.dir);
  for (const n of [...order.filter((o) => names.includes(o)), ...names.filter((n) => !order.includes(n))]) {
    const entry = zip.files[n];
    if (entry) ordered.file(n, await entry.async('uint8array'), { createFolders: false });
  }
  return ordered.generateAsync({ type: 'blob', compression: 'DEFLATE' });
}
