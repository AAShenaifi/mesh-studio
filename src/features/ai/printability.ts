// Design-for-3D-printing check of an AI designer part: build volume, plate contact and overhangs.
// Runs on the rendered mesh in its print orientation (as the designer placed it, +Z up).
import { worldPositions } from '../../scene/geometry';
import type { SceneObject } from '../../scene/types';

export interface PrintTarget {
  /** Printer name, for messages. */
  name: string;
  /** Build plate width x depth and height, mm. */
  bed: [number, number];
  height: number;
  nozzle: number;
  /** Filament in the first slot (name), if known. */
  filament?: string;
}

export interface PrintReport {
  /** Problems the designer should fix, in plain words (empty when the part looks printable). */
  issues: string[];
  /** Neutral facts for the chat (size, contact area, overhang area). */
  facts: string[];
}

/** Steeper than 45° from vertical, with ~3° of slack so exact 45° chamfers pass: normal more than ~42° toward straight down. */
const STEEP = -0.74;
/** Practically flat ceilings (bridges): normal within ~10° of straight down. */
const FLAT = -0.985;

/** The line Mesh Studio adds to each designer request so the model knows what it designs for. */
export const printerLine = (t: PrintTarget) =>
  `[Mesh Studio printer] ${t.name}, build volume ${t.bed[0]} x ${t.bed[1]} x ${t.height} mm, nozzle ${t.nozzle} mm` +
  `${t.filament ? `, filament ${t.filament}` : ''}. Design for this printer.`;

export function checkPrintability(obj: SceneObject, t: PrintTarget): PrintReport {
  const p = worldPositions(obj);
  let minZ = Infinity, maxZ = -Infinity, minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i]!, y = p[i + 1]!, z = p[i + 2]!;
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const size = [maxX - minX, maxY - minY, maxZ - minZ];
  const layer = Math.max(0.1, t.nozzle * 0.5);

  let total = 0, contact = 0, steep = 0, flat = 0;
  let steepLo = Infinity, steepHi = -Infinity;
  for (let i = 0; i < p.length; i += 9) {
    const ax = p[i]!, ay = p[i + 1]!, az = p[i + 2]!;
    const ux = p[i + 3]! - ax, uy = p[i + 4]! - ay, uz = p[i + 5]! - az;
    const vx = p[i + 6]! - ax, vy = p[i + 7]! - ay, vz = p[i + 8]! - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-12) continue;
    const area = len / 2;
    const cz = nz / len;
    total += area;
    if (cz >= STEEP) continue;
    const top = Math.max(az, p[i + 5]!, p[i + 8]!);
    if (top - minZ < layer) {
      if (cz < FLAT) contact += area;
      continue;
    }
    if (cz < FLAT) flat += area;
    else {
      steep += area;
      const low = Math.min(az, p[i + 5]!, p[i + 8]!);
      if (low < steepLo) steepLo = low;
      if (top > steepHi) steepHi = top;
    }
  }

  const issues: string[] = [];
  const facts = [
    `size ${size.map((v) => v.toFixed(1)).join(' x ')} mm`,
    `plate contact ${contact.toFixed(0)} mm²`,
    `steep overhangs ${steep.toFixed(0)} mm²`,
    `flat ceilings ${flat.toFixed(0)} mm²`,
  ];

  const [bx, by] = t.bed;
  const fitsFlat = (size[0]! <= bx && size[1]! <= by) || (size[0]! <= by && size[1]! <= bx);
  if (!fitsFlat || size[2]! > t.height) {
    issues.push(`The part is ${size.map((v) => v.toFixed(1)).join(' x ')} mm, which does not fit the ${t.name} build volume of ${bx} x ${by} x ${t.height} mm. Make it smaller or split it into pieces that join with pins or a dovetail.`);
  }
  if (minZ < -0.01) issues.push(`Part of the model is below the plate (lowest point z = ${minZ.toFixed(2)} mm). Put the lowest face at z = 0.`);

  // Footprint of the bounding box, to judge whether the contact patch is enough to stand on.
  const footprint = Math.max(1, size[0]! * size[1]!);
  if (contact < 20 && contact < footprint * 0.05) {
    issues.push(`Only about ${contact.toFixed(0)} mm² of the part touches the plate, so it will tip over or come loose. Give it a flat base, cut a flat on the bottom, or reorient it so a large flat face is down.`);
  } else if (size[2]! > 4 * Math.sqrt(Math.max(contact, 1)) && size[2]! > 60) {
    issues.push(`The part is ${size[2]!.toFixed(0)} mm tall on a small base (${contact.toFixed(0)} mm² on the plate), so it may wobble or snap. Widen the base, add a flange, or lay it down.`);
  }

  // Overhangs: a little is fine (fillet tops, small chamfers). Flag when it is a real area.
  if (steep > 30 && steep > total * 0.01) {
    issues.push(`About ${steep.toFixed(0)} mm² of downward faces lean more than 45° from vertical (between z = ${steepLo.toFixed(1)} and ${steepHi.toFixed(1)} mm) and would need supports. Change them to 45° chamfers, use teardrop holes, or reorient the part. If they are truly unavoidable, keep them and say supports are needed.`);
  }
  if (flat > 400 && flat > total * 0.05) {
    issues.push(`About ${flat.toFixed(0)} mm² of flat ceilings face the plate. Bridges over 10 mm sag; add 45° chamfers, ribs, or reorient so these faces are not ceilings.`);
  }
  return { issues, facts };
}
