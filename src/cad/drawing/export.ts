import type { Paper } from './types';

/** Dash patterns (paper mm) per line style. */
export const DASH: Record<string, string> = { solid: '', hidden: '1.6 1', center: '6 1.2 1 1.2' };
/** WinAnsi codes for non-ASCII drawing characters (Windows-1252). */
const WINANSI: Record<string, number> = {
  'Ø': 0xd8, 'ø': 0xf8, '°': 0xb0, '±': 0xb1, '×': 0xd7, '÷': 0xf7,
  '—': 0x97, '–': 0x96, '−': 0x2d, '·': 0xb7, '…': 0x85,
  '²': 0xb2, '³': 0xb3, 'µ': 0xb5,
  '\u2018': 0x91, '\u2019': 0x92, '\u201c': 0x93, '\u201d': 0x94,
};
const pdfText = (t: string) => [...t].map((ch) => {
  if (ch === '\\' || ch === '(' || ch === ')') return `\\${ch}`;
  const c = ch.charCodeAt(0);
  if (c >= 0x20 && c <= 0x7e) return ch;
  const w = WINANSI[ch];
  return w !== undefined ? `\\${w.toString(8).padStart(3, '0')}` : '?';
}).join('');
const dxfText = (t: string) => t
  .replace(/Ø|ø/g, '%%c')
  .replace(/°/g, '%%d')
  .replace(/±/g, '%%p')
  .replace(/×/g, 'x')
  .replace(/µ/g, 'u')
  .replace(/[—–−]/g, '-')
  .replace(/·/g, '.')
  .replace(/…/g, '...')
  .replace(/[\u2018\u2019]/g, "'")
  .replace(/[\u201c\u201d]/g, '"')
  .replace(/[^\x20-\x7e]/g, '?');
/** Standard AutoCAD DXF lineweights in hundredths of mm (group code 370). */
const DXF_LWS = [0, 5, 9, 13, 15, 18, 20, 25, 30, 35, 40, 50, 53, 60, 70, 80, 90, 100, 106, 120, 140, 158, 200, 211] as const;
const dxfLw = (mm: number): number => {
  const target = mm * 100;
  let best: number = DXF_LWS[0];
  let bestD = Infinity;
  for (const w of DXF_LWS) {
    const d = Math.abs(w - target);
    if (d < bestD) { bestD = d; best = w; }
  }
  return best;
};
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const n = (v: number) => (Math.round(v * 1000) / 1000).toString();
const normDeg = (deg: number) => {
  const r = ((deg % 360) + 360) % 360;
  return Math.abs(r - 360) < 1e-6 ? 0 : r;
};

/** Sheet as SVG (mm units). */
export function paperToSvg(p: Paper, opts: { background?: boolean } = {}): string {
  const out: string[] = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${p.w}mm" height="${p.h}mm" viewBox="0 0 ${p.w} ${p.h}">`);
  if (opts.background !== false) out.push(`<rect width="${p.w}" height="${p.h}" fill="#ffffff"/>`);
  out.push('<g stroke="#000" stroke-linecap="round" fill="none">');
  for (const l of p.lines) out.push(`<line x1="${n(l.x1)}" y1="${n(l.y1)}" x2="${n(l.x2)}" y2="${n(l.y2)}" stroke-width="${l.w}"${DASH[l.style ?? 'solid'] ? ` stroke-dasharray="${DASH[l.style ?? 'solid']}"` : ''} data-layer="${l.layer}"/>`);
  out.push('</g><g fill="#000">');
  for (const t of p.tris) out.push(`<polygon points="${t.pts.map(n).join(' ')}"/>`);
  out.push('</g><g fill="#000" font-family="Helvetica, Arial, sans-serif">');
  for (const t of p.texts) out.push(`<text x="${n(t.x)}" y="${n(t.y)}" font-size="${t.size}" text-anchor="${t.anchor}"${t.bold ? ' font-weight="700"' : ''}${t.rot ? ` transform="rotate(${n(t.rot)} ${n(t.x)} ${n(t.y)})"` : ''} data-layer="${t.layer}">${esc(t.text)}</text>`);
  out.push('</g></svg>');
  return out.join('\n');
}

function pdfContentStream(p: Paper): string {
  const k = 72 / 25.4;
  const X = (x: number) => (x * k).toFixed(2), Y = (y: number) => ((p.h - y) * k).toFixed(2);
  const c: string[] = ['1 J 1 j 0 0 0 RG 0 0 0 rg'];
  for (const l of p.lines) {
    const pat = DASH[l.style ?? 'solid'];
    c.push(`${(l.w * k).toFixed(2)} w ${pat ? `[${pat.split(' ').map((v) => (Number(v) * k).toFixed(2)).join(' ')}] 0 d` : '[] 0 d'} ${X(l.x1)} ${Y(l.y1)} m ${X(l.x2)} ${Y(l.y2)} l S`);
  }
  for (const t of p.tris) c.push(`${X(t.pts[0])} ${Y(t.pts[1])} m ${X(t.pts[2])} ${Y(t.pts[3])} l ${X(t.pts[4])} ${Y(t.pts[5])} l f`);
  for (const t of p.texts) {
    const size = t.size * k * 1.0;
    const txt = pdfText(t.text);
    const w = t.text.length * size * (t.bold ? 0.56 : 0.52);
    const dx = t.anchor === 'middle' ? -w / 2 : t.anchor === 'end' ? -w : 0;
    const r = (-(t.rot ?? 0) * Math.PI) / 180, cs = Math.cos(r), sn = Math.sin(r);
    const ox = t.x * k + dx * cs, oy = (p.h - t.y) * k + dx * sn;
    c.push(`BT /${t.bold ? 'F2' : 'F1'} ${size.toFixed(2)} Tf ${cs.toFixed(4)} ${sn.toFixed(4)} ${(-sn).toFixed(4)} ${cs.toFixed(4)} ${ox.toFixed(2)} ${oy.toFixed(2)} Tm (${txt}) Tj ET`);
  }
  return c.join('\n');
}

/** Multi-page vector PDF (Helvetica, supports distinct sheet dimensions/orientations per page). */
export function papersToPdf(sheets: Paper[]): Uint8Array {
  const k = 72 / 25.4;
  const list: Paper[] = sheets.length ? sheets : [{ w: 297, h: 210, lines: [], texts: [], tris: [], placed: [], scale: 1, cuts: [] }];
  const kids = list.map((_, i) => `${5 + i * 2} 0 R`);
  const objs: string[] = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${list.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
  ];
  list.forEach((p, i) => {
    const contentId = 6 + i * 2;
    const stream = pdfContentStream(p);
    objs.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${(p.w * k).toFixed(2)} ${(p.h * k).toFixed(2)}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentId} 0 R >>`,
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    );
  });
  let pdf = '%PDF-1.4\n';
  const offs: number[] = [];
  objs.forEach((o, i) => { offs.push(pdf.length); pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new TextEncoder().encode(pdf);
}

/** Minimal single-page vector PDF (Helvetica). */
export function paperToPdf(p: Paper): Uint8Array {
  return papersToPdf([p]);
}

/** AutoCAD R12 DXF: LINE / CIRCLE / ARC / SOLID / TEXT on standard layers (mm, y up). */
export function paperToDxf(p: Paper): string {
  const o: string[] = [];
  const g = (code: number, v: string | number) => o.push(String(code), typeof v === 'number' ? n(v) : v);
  const Y = (y: number) => p.h - y;
  g(0, 'SECTION'); g(2, 'HEADER'); g(9, '$INSUNITS'); g(70, 4); g(9, '$EXTMIN'); g(10, 0); g(20, 0); g(9, '$EXTMAX'); g(10, p.w); g(20, p.h); g(0, 'ENDSEC');
  g(0, 'SECTION'); g(2, 'TABLES');
  g(0, 'TABLE'); g(2, 'LTYPE'); g(70, 3);
  g(0, 'LTYPE'); g(2, 'CONTINUOUS'); g(70, 0); g(3, 'Solid line'); g(72, 65); g(73, 0); g(40, 0);
  g(0, 'LTYPE'); g(2, 'HIDDEN'); g(70, 0); g(3, '__ __ __'); g(72, 65); g(73, 2); g(40, 2.6); g(49, 1.6); g(49, -1);
  g(0, 'LTYPE'); g(2, 'CENTER'); g(70, 0); g(3, '____ _ ____'); g(72, 65); g(73, 4); g(40, 9.4); g(49, 6); g(49, -1.2); g(49, 1); g(49, -1.2);
  g(0, 'ENDTAB');
  const LAYERS = [
    ['VISIBLE', 7, 'CONTINUOUS', 50],
    ['HIDDEN', 8, 'HIDDEN', 25],
    ['DIM', 3, 'CONTINUOUS', 18],
    ['FRAME', 7, 'CONTINUOUS', 35],
    ['CENTER', 1, 'CENTER', 18],
    ['HATCH', 9, 'CONTINUOUS', 18],
    ['NOTE', 5, 'CONTINUOUS', 25],
  ] as const;
  g(0, 'TABLE'); g(2, 'LAYER'); g(70, LAYERS.length);
  for (const [name, color, lt, lw] of LAYERS) { g(0, 'LAYER'); g(2, name); g(70, 0); g(62, color); g(6, lt); g(370, lw); }
  g(0, 'ENDTAB'); g(0, 'ENDSEC');
  g(0, 'SECTION'); g(2, 'ENTITIES');
  const hasNativeCurves = !!(p.circles?.length || p.arcs?.length);
  for (const l of p.lines) {
    if (l.dxfSkip && hasNativeCurves) continue;
    g(0, 'LINE'); g(8, l.layer.toUpperCase());
    if (l.style === 'center' && l.layer !== 'center') g(6, 'CENTER');
    else if (l.style === 'hidden' && l.layer !== 'hidden') g(6, 'HIDDEN');
    g(370, dxfLw(l.w));
    g(10, l.x1); g(20, Y(l.y1)); g(30, 0); g(11, l.x2); g(21, Y(l.y2)); g(31, 0);
  }
  for (const c of p.circles ?? []) {
    if (!(c.r > 0)) continue;
    g(0, 'CIRCLE'); g(8, c.layer.toUpperCase());
    if (c.style === 'center' && c.layer !== 'center') g(6, 'CENTER');
    else if (c.style === 'hidden' && c.layer !== 'hidden') g(6, 'HIDDEN');
    g(370, dxfLw(c.width));
    g(10, c.cx); g(20, Y(c.cy)); g(30, 0); g(40, c.r);
  }
  for (const a of p.arcs ?? []) {
    if (!(a.r > 0)) continue;
    g(0, 'ARC'); g(8, a.layer.toUpperCase());
    if (a.style === 'center' && a.layer !== 'center') g(6, 'CENTER');
    else if (a.style === 'hidden' && a.layer !== 'hidden') g(6, 'HIDDEN');
    g(370, dxfLw(a.width));
    g(10, a.cx); g(20, Y(a.cy)); g(30, 0); g(40, a.r);
    g(50, normDeg(a.startAngle)); g(51, normDeg(a.endAngle));
  }
  for (const t of p.tris) { g(0, 'SOLID'); g(8, t.layer.toUpperCase()); g(10, t.pts[0]); g(20, Y(t.pts[1])); g(11, t.pts[2]); g(21, Y(t.pts[3])); g(12, t.pts[4]); g(22, Y(t.pts[5])); g(13, t.pts[4]); g(23, Y(t.pts[5])); }
  for (const t of p.texts) {
    const h = t.anchor === 'middle' ? 1 : t.anchor === 'end' ? 2 : 0;
    g(0, 'TEXT'); g(8, t.layer.toUpperCase()); g(10, t.x); g(20, Y(t.y)); g(30, 0); g(40, t.size * 0.72); g(1, dxfText(t.text));
    if (t.rot) g(50, -t.rot);
    if (h) { g(72, h); g(11, t.x); g(21, Y(t.y)); g(31, 0); }
  }
  g(0, 'ENDSEC'); g(0, 'EOF');
  return o.join('\n');
}
