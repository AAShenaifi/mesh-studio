import type { FlatPattern } from './featuresExtra';

const f = (n: number) => (Math.abs(n) < 1e-9 ? '0' : Number(n.toFixed(6)).toString());

/**
 * DXF (R12, millimetres) of a sheet-metal flat pattern: the cut outline on OUTLINE, bend centre lines on
 * BEND_UP / BEND_DOWN (dashed) with a note per bend on BEND_NOTES, formed features on FORM.
 */
export function flatToDxf(flat: FlatPattern, name: string): string {
  const out: string[] = [];
  const g = (code: number, v: string | number) => out.push(String(code), typeof v === 'number' ? f(v) : v);
  g(0, 'SECTION'); g(2, 'HEADER');
  g(9, '$ACADVER'); g(1, 'AC1009');
  g(9, '$INSUNITS'); g(70, 4);
  g(9, '$EXTMIN'); g(10, flat.min[0]); g(20, flat.min[1]); g(30, 0);
  g(9, '$EXTMAX'); g(10, flat.max[0]); g(20, flat.max[1]); g(30, 0);
  g(0, 'ENDSEC');
  g(0, 'SECTION'); g(2, 'TABLES');
  g(0, 'TABLE'); g(2, 'LTYPE'); g(70, 2);
  g(0, 'LTYPE'); g(2, 'CONTINUOUS'); g(70, 0); g(3, 'Solid line'); g(72, 65); g(73, 0); g(40, 0);
  g(0, 'LTYPE'); g(2, 'DASHED'); g(70, 0); g(3, '__ __ __'); g(72, 65); g(73, 2); g(40, 4.5); g(49, 3); g(49, -1.5);
  g(0, 'ENDTAB');
  const layers: Array<[string, number, string]> = [['OUTLINE', 7, 'CONTINUOUS'], ['BEND_UP', 3, 'DASHED'], ['BEND_DOWN', 1, 'DASHED'], ['BEND_NOTES', 8, 'CONTINUOUS'], ['FORM', 5, 'CONTINUOUS']];
  g(0, 'TABLE'); g(2, 'LAYER'); g(70, layers.length);
  for (const [n, c, lt] of layers) { g(0, 'LAYER'); g(2, n); g(70, 0); g(62, c); g(6, lt); }
  g(0, 'ENDTAB');
  g(0, 'ENDSEC');
  g(0, 'SECTION'); g(2, 'ENTITIES');
  const line = (layer: string, a: [number, number], b: [number, number]) => { g(0, 'LINE'); g(8, layer); g(10, a[0]); g(20, a[1]); g(30, 0); g(11, b[0]); g(21, b[1]); g(31, 0); };
  for (const c of flat.outline) {
    if (c.t === 'line') line('OUTLINE', c.a, c.b);
    else if (c.t === 'arc') {
      if (Math.abs(c.a1 - c.a0) >= 359.999) { g(0, 'CIRCLE'); g(8, 'OUTLINE'); g(10, c.c[0]); g(20, c.c[1]); g(30, 0); g(40, c.r); }
      else { g(0, 'ARC'); g(8, 'OUTLINE'); g(10, c.c[0]); g(20, c.c[1]); g(30, 0); g(40, c.r); g(50, c.a0); g(51, c.a1); }
    } else for (let i = 1; i < c.pts.length; i++) line('OUTLINE', c.pts[i - 1]!, c.pts[i]!);
  }
  for (const b of flat.bends) {
    line(b.up ? 'BEND_UP' : 'BEND_DOWN', b.a, b.b);
    const mx = (b.a[0] + b.b[0]) / 2, my = (b.a[1] + b.b[1]) / 2;
    const ang = (Math.atan2(b.b[1] - b.a[1], b.b[0] - b.a[0]) * 180) / Math.PI;
    const rot = ang > 90 || ang < -90 ? ang + 180 : ang;
    g(0, 'TEXT'); g(8, 'BEND_NOTES'); g(10, mx); g(20, my + 0.6); g(30, 0); g(40, 1.8); g(1, `${b.up ? 'UP' : 'DOWN'} ${Number(b.angle.toFixed(2))}%%d R${Number(b.radius.toFixed(3))}`); g(50, rot);
  }
  for (const m of flat.marks) for (let i = 0; i < m.length; i++) line('FORM', m[i]!, m[(i + 1) % m.length]!);
  g(0, 'ENDSEC');
  g(0, 'EOF');
  void name;
  return out.join('\n') + '\n';
}

const escXml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * Millimetre-scale SVG of a sheet-metal flat pattern (cut outline, UP/DOWN dashed bend lines, bend notes, formed marks).
 */
export function flatToSvg(flat: FlatPattern, name: string): string {
  const pad = 4;
  const minX = flat.min[0] - pad;
  const minY = flat.min[1] - pad;
  const w = Math.max(1, flat.max[0] - flat.min[0] + pad * 2);
  const h = Math.max(1, flat.max[1] - flat.min[1] + pad * 2);
  const Y = (y: number) => flat.max[1] + flat.min[1] - y;
  const lines: string[] = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${f(w)}mm" height="${f(h)}mm" viewBox="${f(minX)} ${f(minY)} ${f(w)} ${f(h)}">`,
    `<title>${escXml(name)} flat pattern</title>`,
    `<g id="OUTLINE" fill="none" stroke="#111111" stroke-width="0.25" stroke-linecap="round" stroke-linejoin="round">`,
  ];
  for (const c of flat.outline) {
    if (c.t === 'line') {
      lines.push(`  <line x1="${f(c.a[0])}" y1="${f(Y(c.a[1]))}" x2="${f(c.b[0])}" y2="${f(Y(c.b[1]))}"/>`);
    } else if (c.t === 'arc') {
      const span = Math.abs(c.a1 - c.a0);
      if (span >= 359.999) {
        lines.push(`  <circle cx="${f(c.c[0])}" cy="${f(Y(c.c[1]))}" r="${f(c.r)}"/>`);
      } else {
        const r0 = (c.a0 * Math.PI) / 180;
        const r1 = (c.a1 * Math.PI) / 180;
        const x0 = c.c[0] + c.r * Math.cos(r0), y0 = Y(c.c[1] + c.r * Math.sin(r0));
        const x1 = c.c[0] + c.r * Math.cos(r1), y1 = Y(c.c[1] + c.r * Math.sin(r1));
        const large = ((c.a1 - c.a0 + 360) % 360) > 180 ? 1 : 0;
        lines.push(`  <path d="M ${f(x0)} ${f(y0)} A ${f(c.r)} ${f(c.r)} 0 ${large} 0 ${f(x1)} ${f(y1)}"/>`);
      }
    } else if (c.pts.length >= 2) {
      const pts = c.pts.map((p) => `${f(p[0])},${f(Y(p[1]))}`).join(' ');
      lines.push(`  <polyline points="${pts}"/>`);
    }
  }
  lines.push(`</g>`);
  if (flat.bends.length) {
    lines.push(`<g id="BEND_LINES" fill="none" stroke-width="0.25" stroke-dasharray="3,1.5">`);
    for (const b of flat.bends) {
      lines.push(`  <line x1="${f(b.a[0])}" y1="${f(Y(b.a[1]))}" x2="${f(b.b[0])}" y2="${f(Y(b.b[1]))}" stroke="${b.up ? '#1a9e52' : '#d93838'}"/>`);
    }
    lines.push(`</g>`);
    lines.push(`<g id="BEND_NOTES" fill="#555555" font-family="sans-serif" font-size="2.2" text-anchor="middle">`);
    for (const b of flat.bends) {
      const mx = (b.a[0] + b.b[0]) / 2;
      const my = Y((b.a[1] + b.b[1]) / 2) - 0.8;
      const ang = -(Math.atan2(b.b[1] - b.a[1], b.b[0] - b.a[0]) * 180) / Math.PI;
      const rot = ang > 90 || ang < -90 ? ang + 180 : ang;
      const label = `${b.up ? 'UP' : 'DOWN'} ${Number(b.angle.toFixed(2))}° R${Number(b.radius.toFixed(3))}`;
      lines.push(`  <text x="${f(mx)}" y="${f(my)}" transform="rotate(${f(rot)} ${f(mx)} ${f(my)})">${escXml(label)}</text>`);
    }
    lines.push(`</g>`);
  }
  if (flat.marks.length) {
    lines.push(`<g id="FORM" fill="none" stroke="#2563eb" stroke-width="0.25">`);
    for (const m of flat.marks) {
      if (m.length >= 2) lines.push(`  <polygon points="${m.map((p) => `${f(p[0])},${f(Y(p[1]))}`).join(' ')}"/>`);
    }
    lines.push(`</g>`);
  }
  lines.push(`</svg>`);
  return lines.join('\n') + '\n';
}
