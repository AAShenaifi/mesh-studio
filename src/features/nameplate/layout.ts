// Text → positioned letter outlines (millimetres, Y up) from an OpenType font. Every character, spaces included,
// is one "slot" so each can be edited on its own.
import type opentype from 'opentype.js';
import type { NameSettings } from './types';

export type Pt = [number, number];
export interface Slot { index: number; ch: string; line: number; space: boolean; missing: boolean; contours: Pt[][] }
export interface Layout { slots: Slot[]; missing: string[] }

const RTL = /[֐-ࣿיִ-﷿ﹰ-﻿]/;

function flatten(path: opentype.Path, seg: number): Pt[][] {
  const out: Pt[][] = [];
  let cur: Pt[] = [];
  let px = 0, py = 0;
  const push = (x: number, y: number) => { cur.push([x, -y]); px = x; py = y; };
  for (const c of path.commands) {
    if (c.type === 'M') { if (cur.length) out.push(cur); cur = []; push(c.x, c.y); }
    else if (c.type === 'L') push(c.x, c.y);
    else if (c.type === 'Q') {
      const x0 = px, y0 = py;
      for (let i = 1; i <= seg; i++) { const t = i / seg, u = 1 - t; push(u * u * x0 + 2 * u * t * c.x1 + t * t * c.x, u * u * y0 + 2 * u * t * c.y1 + t * t * c.y); }
    } else if (c.type === 'C') {
      const x0 = px, y0 = py;
      for (let i = 1; i <= seg; i++) {
        const t = i / seg, u = 1 - t;
        push(u * u * u * x0 + 3 * u * u * t * c.x1 + 3 * u * t * t * c.x2 + t * t * t * c.x, u * u * u * y0 + 3 * u * u * t * c.y1 + 3 * u * t * t * c.y2 + t * t * t * c.y);
      }
    } else if (c.type === 'Z') { if (cur.length) out.push(cur); cur = []; }
  }
  if (cur.length) out.push(cur);
  // drop the duplicated closing point
  return out.map((c) => { const a = c[0]!, b = c[c.length - 1]!; return c.length > 1 && Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6 ? c.slice(0, -1) : c; }).filter((c) => c.length >= 3);
}

export function layoutText(font: opentype.Font, s: NameSettings, curveSeg = 8): Layout {
  const upm = font.unitsPerEm || 1000;
  const H = font.charToGlyph('H');
  const capUnits = H && H.index !== 0 ? H.getBoundingBox().y2 : 0;
  const k = s.size / (capUnits > 0 ? capUnits : (font.ascender || upm * 0.75) * 0.8); // mm per font unit
  const slots: Slot[] = [];
  const missing = new Set<string>();
  const lines = s.text.split(/\r?\n/);
  const rows: Array<{ x: number; adv: number; g: opentype.Glyph; ch: string; w: number }[]> = [];
  for (const line of lines) {
    const rtl = RTL.test(line);
    let glyphs: Array<{ g: opentype.Glyph; ch: string }>;
    if (rtl) glyphs = font.stringToGlyphs(line).reverse().map((g) => ({ g, ch: g.unicode ? String.fromCodePoint(g.unicode) : g.index === 0 ? '?' : ' ' }));
    else glyphs = Array.from(line).map((ch) => ({ g: font.charToGlyph(ch), ch }));
    const row: (typeof rows)[number] = [];
    let x = 0;
    let prev: opentype.Glyph | null = null;
    for (const { g, ch } of glyphs) {
      if (prev && !rtl) x += font.getKerningValue(prev, g) * k;
      const adv = (g.advanceWidth ?? upm * 0.5) * k;
      row.push({ x, adv, g, ch, w: adv });
      x += adv + s.spacing;
      prev = g;
    }
    rows.push(row);
  }
  const widths = rows.map((r) => (r.length ? r[r.length - 1]!.x + r[r.length - 1]!.adv : 0));
  const maxW = Math.max(0, ...widths);
  let index = 0;
  rows.forEach((row, li) => {
    const off = s.align === 'left' ? 0 : s.align === 'right' ? maxW - widths[li]! : (maxW - widths[li]!) / 2;
    const baseY = -li * s.size * s.lineSpacing;
    for (const it of row) {
      const edit = s.edits[index] ?? {};
      const space = /^\s$/.test(it.ch);
      const notdef = !space && it.g.index === 0;
      if (notdef) missing.add(it.ch);
      let contours: Pt[][] = [];
      if (!space && !notdef) {
        const path = it.g.getPath(0, 0, k * upm);
        const sc = edit.scale ?? 1, cx = it.adv / 2, dy = edit.dy ?? 0;
        contours = flatten(path, curveSeg).map((c) => c.map(([px, py]) => [off + it.x + cx + (px - cx) * sc, baseY + dy + py * sc] as Pt));
      }
      slots.push({ index, ch: it.ch, line: li, space, missing: notdef, contours });
      index++;
    }
  });
  return { slots, missing: [...missing] };
}
