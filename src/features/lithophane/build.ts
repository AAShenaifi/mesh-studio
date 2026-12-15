import { isFlat, isRound, type Gray, type LithoMesh, type LithoSettings } from './types';

/**
 * Lithophane mesher. The picture is a grid of thickness values laid on a
 * surface: (u right, v up, d toward the viewer) is mapped to flat, curved,
 * cylinder, lamp or globe space. Front surface at d = f, back at d = b, walls on
 * every boundary edge of the included cells, so the result is one closed,
 * consistently wound solid (also for masks with holes, like the hanger).
 */

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);

/** Brightness / contrast / gamma on a 0..1 grey value. */
export function adjust(v: number, s: Pick<LithoSettings, 'brightness' | 'contrast' | 'gamma'>) {
  const c = s.contrast >= 0 ? 1 + s.contrast / 25 : 1 + s.contrast / 100;
  let x = (v - 0.5) * c + 0.5 + s.brightness / 100;
  x = clamp01(x);
  return Math.pow(x, 1 / Math.max(0.05, s.gamma));
}

/** Bilinear sample of a grey image at pixel coordinates. */
function sample(g: Gray, x: number, y: number) {
  x = Math.max(0, Math.min(g.w - 1, x));
  y = Math.max(0, Math.min(g.h - 1, y));
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const x1 = Math.min(g.w - 1, x0 + 1), y1 = Math.min(g.h - 1, y0 + 1);
  const fx = x - x0, fy = y - y0;
  const a = g.v[y0 * g.w + x0]!, b = g.v[y0 * g.w + x1]!, c = g.v[y1 * g.w + x0]!, d = g.v[y1 * g.w + x1]!;
  return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
}

/** Grey (Rec. 709 luma) from RGBA; transparent pixels count as white (thinnest). */
export function toGray(w: number, h: number, rgba: Uint8ClampedArray | Uint8Array): Gray {
  const v = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const a = rgba[i * 4 + 3]! / 255;
    const l = (0.2126 * rgba[i * 4]! + 0.7152 * rgba[i * 4 + 1]! + 0.0722 * rgba[i * 4 + 2]!) / 255;
    v[i] = l * a + (1 - a);
  }
  return { w, h, v };
}

function inHeart(x: number, y: number) {
  // x, y in -1..1 (y up); classic implicit heart, scaled to fill the box
  const X = x * 1.15, Y = y * 1.2 + 0.15;
  const q = X * X + Y * Y - 1;
  return q * q * q - X * X * Y * Y * Y <= 0;
}

function inHexagon(x: number, y: number) {
  // pointy-left hexagon filling the box width
  const ax = Math.abs(x), ay = Math.abs(y);
  return ay <= 1 && ax + ay * 0.5 <= 1;
}

export interface LithoPlan {
  nu: number;
  nv: number;
  wrapU: boolean;
  du: number;
  dv: number;
  width: number;
  height: number;
}

/** Builds the solid. `res` overrides the mesh spacing (previews use a coarser one). */
export function buildLitho(img: Gray, s: LithoSettings, res = s.resolution): LithoMesh {
  const shape = s.shape;
  const flat = isFlat(shape);
  const round = isRound(shape);
  const aspect = img.h / img.w;
  const maxT = Math.max(0.2, s.maxThickness);
  const minT = Math.max(0.1, Math.min(maxT, s.minThickness));
  const frameT = Math.max(minT, s.frameThickness || maxT);
  const B = Math.max(0, s.border);
  const wrapU = shape === 'cylinder' || shape === 'lamp' || shape === 'globe';

  // ---- layout in (u, v) millimetres ----
  let picW: number, picH: number, totalW: number, totalH: number, picLeft: number, picBottom: number;
  let hanger: { cu: number; cv: number; r: number; tab: number } | null = null;
  const thickBack = Math.max(maxT, frameT);
  const globeLat0 = ((-90 + Math.max(15, Math.min(120, s.globeOpening))) * Math.PI) / 180;
  const globeLat1 = (75 * Math.PI) / 180;
  const Rglobe = Math.max(5, s.diameter / 2 - thickBack);
  if (round) {
    const circumference = shape === 'globe' ? 2 * Math.PI * Rglobe : Math.PI * Math.max(10, s.diameter - 2 * thickBack);
    totalW = picW = circumference;
    picLeft = 0;
    const band = Math.max(0, s.band);
    if (shape === 'globe') {
      totalH = Rglobe * (globeLat1 - globeLat0);
      picBottom = 0;
      picH = totalH;
    } else {
      picH = picW * aspect;
      picBottom = band;
      totalH = picH + 2 * band;
    }
  } else {
    picW = Math.max(5, s.size);
    picH = picW * aspect;
    const bottom = flat && s.upright && s.stand > 0 ? Math.max(B, 4) : B;
    picBottom = bottom;
    totalW = picW + 2 * B;
    totalH = picH + bottom + B;
    picLeft = -picW / 2;
    if (flat && s.hanger) {
      const r = Math.max(1, s.hangerDiameter / 2);
      const tab = 2 * r + 5;
      hanger = { cu: 0, cv: totalH + tab / 2 - 0.5, r, tab };
      totalH += tab;
    }
  }

  // ---- grid ----
  const step = Math.max(0.05, res);
  const cellsU = Math.max(wrapU ? 12 : 2, Math.round(totalW / step));
  const cellsV = Math.max(2, Math.round(totalH / step));
  const du = totalW / cellsU, dv = totalH / cellsV;
  const nu = wrapU ? cellsU : cellsU + 1;
  const nv = cellsV + 1;
  const U = (i: number) => (wrapU ? i * du : i * du - totalW / 2);
  const V = (j: number) => j * dv;

  // ---- which cells exist ----
  const cellOn = new Uint8Array(cellsU * cellsV);
  const outlineH = hanger ? totalH - hanger.tab : totalH;
  for (let j = 0; j < cellsV; j++) for (let i = 0; i < cellsU; i++) {
    const cu = U(i) + du / 2, cv = V(j) + dv / 2;
    let on = true;
    if (flat && cv < outlineH) {
      const x = (cu / totalW) * 2, y = ((cv - outlineH / 2) / outlineH) * 2;
      if (shape === 'circle') {
        const rx = Math.min(totalW, outlineH) / totalW, ry = Math.min(totalW, outlineH) / outlineH;
        on = (x / rx) ** 2 + (y / ry) ** 2 <= 1;
      } else if (shape === 'oval') on = x * x + y * y <= 1;
      else if (shape === 'heart') on = inHeart(x, y);
      else if (shape === 'hexagon') on = inHexagon(x, y);
      else if (shape === 'rounded') {
        const rr = Math.min(totalW, outlineH) * 0.12;
        const ax = Math.abs(cu) - (totalW / 2 - rr), ay = Math.abs(cv - outlineH / 2) - (outlineH / 2 - rr);
        on = !(ax > 0 && ay > 0 && ax * ax + ay * ay > rr * rr);
      }
    }
    if (hanger && cv >= outlineH) {
      // tab: half disc above a block that joins the frame
      const R2 = hanger.r + 2.5;
      const dx = cu - hanger.cu, dy = cv - hanger.cv;
      on = (Math.abs(dx) <= R2 && cv <= hanger.cv) || dx * dx + dy * dy <= R2 * R2;
    }
    if (hanger) {
      const dx = cu - hanger.cu, dy = cv - hanger.cv;
      if (dx * dx + dy * dy < hanger.r * hanger.r) on = false;
    }
    cellOn[j * cellsU + i] = on ? 1 : 0;
  }
  const cell = (i: number, j: number) => {
    if (j < 0 || j >= cellsV) return 0;
    if (wrapU) i = ((i % cellsU) + cellsU) % cellsU;
    else if (i < 0 || i >= cellsU) return 0;
    return cellOn[j * cellsU + i]!;
  };

  // ---- distance (mm) from each vertex to the outline, for the frame ----
  const INF = 1e9;
  const dist = new Float32Array(nu * nv).fill(INF);
  const used = new Uint8Array(nu * nv);
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    const a = cell(i - 1, j - 1), b = cell(i, j - 1), c = cell(i - 1, j), d = cell(i, j);
    const n = a + b + c + d;
    if (n) used[j * nu + i] = 1;
    if (n && n < 4) dist[j * nu + i] = 0;
  }
  const dd = Math.hypot(du, dv);
  const relax = (k: number, k2: number, w: number) => {
    const v = dist[k2]! + w;
    if (v < dist[k]!) dist[k] = v;
  };
  // two chamfer passes (wrap-aware in u)
  for (let pass = 0; pass < 2; pass++) {
    for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
      const k = j * nu + i;
      const il = wrapU ? (i - 1 + nu) % nu : i - 1;
      if (il >= 0) relax(k, j * nu + il, du);
      if (j > 0) {
        relax(k, (j - 1) * nu + i, dv);
        if (il >= 0) relax(k, (j - 1) * nu + il, dd);
        const ir = wrapU ? (i + 1) % nu : i + 1;
        if (ir < nu) relax(k, (j - 1) * nu + ir, dd);
      }
    }
    for (let j = nv - 1; j >= 0; j--) for (let i = nu - 1; i >= 0; i--) {
      const k = j * nu + i;
      const ir = wrapU ? (i + 1) % nu : i + 1;
      if (ir < nu) relax(k, j * nu + ir, du);
      if (j < nv - 1) {
        relax(k, (j + 1) * nu + i, dv);
        if (ir < nu) relax(k, (j + 1) * nu + ir, dd);
        const il = wrapU ? (i - 1 + nu) % nu : i - 1;
        if (il >= 0) relax(k, (j + 1) * nu + il, dd);
      }
    }
  }

  // ---- thickness per vertex: front f, back b ----
  const f = new Float32Array(nu * nv);
  const b = new Float32Array(nu * nv);
  const standRows = flat && s.upright && s.stand > 0 ? picBottom : 0;
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    const k = j * nu + i;
    if (!used[k]) continue;
    const u = U(i), v = V(j);
    const inPic = u >= picLeft - 1e-6 && u <= picLeft + picW + 1e-6 && v >= picBottom - 1e-6 && v <= picBottom + picH + 1e-6;
    // round shapes: the bands are frame; flat/curved: the border along the outline is frame
    const frame = !inPic || (!round && dist[k]! < B - 1e-6) || (hanger !== null && v > outlineH - 1e-6);
    let t: number;
    if (frame) t = frameT;
    else {
      let px = ((u - picLeft) / picW) * (img.w - 1);
      if (s.mirror) px = img.w - 1 - px;
      const py = (1 - (v - picBottom) / picH) * (img.h - 1);
      const g = adjust(sample(img, px, py), s);
      t = minT + (s.negative ? g : 1 - g) * (maxT - minT);
    }
    f[k] = t;
    b[k] = 0;
    if (standRows && v <= standRows + 1e-6) {
      const half = Math.max(s.stand, frameT) / 2;
      b[k] = frameT / 2 - half;
      f[k] = frameT / 2 + half;
    }
  }

  // ---- map (u, v, d) to space; d points toward the viewer (-y) ----
  const A = (Math.max(10, Math.min(350, s.curve)) * Math.PI) / 180;
  const Rarc = totalW / A;
  const Rbot = Math.max(5, s.diameter / 2 - thickBack);
  const Rtop = Math.max(5, s.topDiameter / 2 - thickBack);
  const map = (u: number, v: number, d: number, out: Float32Array, o: number) => {
    let x: number, y: number, z: number;
    switch (shape) {
      case 'outer': {
        const th = u / Rarc, rho = Rarc + d;
        x = rho * Math.sin(th); y = Rarc - rho * Math.cos(th); z = v;
        break;
      }
      case 'inner': {
        const th = u / Rarc, rho = Rarc - d;
        x = rho * Math.sin(th); y = rho * Math.cos(th) - Rarc; z = v;
        break;
      }
      case 'cylinder':
      case 'lamp': {
        const th = (u / totalW) * 2 * Math.PI;
        const R = shape === 'lamp' ? Rbot + (Rtop - Rbot) * (v / totalH) : Rbot;
        const rho = R + d;
        x = rho * Math.sin(th); y = -rho * Math.cos(th); z = v;
        break;
      }
      case 'globe': {
        const th = (u / totalW) * 2 * Math.PI;
        const ph = globeLat0 + (v / totalH) * (globeLat1 - globeLat0);
        const rho = Rglobe + d;
        x = rho * Math.cos(ph) * Math.sin(th); y = -rho * Math.cos(ph) * Math.cos(th); z = rho * Math.sin(ph);
        break;
      }
      default:
        if (s.upright) { x = u; y = -d; z = v; }
        else { x = u; y = v; z = d; }
    }
    out[o] = x; out[o + 1] = y; out[o + 2] = z;
  };

  // vertex positions (front and back)
  const P = new Float32Array(nu * nv * 3), Q = new Float32Array(nu * nv * 3);
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    const k = j * nu + i;
    if (!used[k]) continue;
    map(U(i), V(j), f[k]!, P, k * 3);
    map(U(i), V(j), b[k]!, Q, k * 3);
  }

  // ---- triangles ----
  let cells = 0, walls = 0;
  for (let j = 0; j < cellsV; j++) for (let i = 0; i < cellsU; i++) {
    if (!cellOn[j * cellsU + i]) continue;
    cells++;
    if (!cell(i + 1, j)) walls++;
    if (!cell(i - 1, j)) walls++;
    if (!cell(i, j + 1)) walls++;
    if (!cell(i, j - 1)) walls++;
  }
  const triangles = cells * 4 + walls * 2;
  const out = new Float32Array(triangles * 9);
  let t = 0;
  const vid = (i: number, j: number) => j * nu + (wrapU ? i % nu : i);
  const put = (A3: Float32Array, a: number, B3: Float32Array, bb: number, C3: Float32Array, c: number) => {
    const o = t * 9;
    out[o] = A3[a * 3]!; out[o + 1] = A3[a * 3 + 1]!; out[o + 2] = A3[a * 3 + 2]!;
    out[o + 3] = B3[bb * 3]!; out[o + 4] = B3[bb * 3 + 1]!; out[o + 5] = B3[bb * 3 + 2]!;
    out[o + 6] = C3[c * 3]!; out[o + 7] = C3[c * 3 + 1]!; out[o + 8] = C3[c * 3 + 2]!;
    t++;
  };
  for (let j = 0; j < cellsV; j++) for (let i = 0; i < cellsU; i++) {
    if (!cellOn[j * cellsU + i]) continue;
    const a = vid(i, j), bq = vid(i + 1, j), c = vid(i + 1, j + 1), d = vid(i, j + 1);
    // front (outward +d): counter-clockwise in (u, v); split along the shorter-relief diagonal
    put(P, a, P, bq, P, c); put(P, a, P, c, P, d);
    // back (outward -d)
    put(Q, a, Q, c, Q, bq); put(Q, a, Q, d, Q, c);
    if (!cell(i + 1, j)) { put(Q, bq, Q, c, P, c); put(Q, bq, P, c, P, bq); }
    if (!cell(i - 1, j)) { put(Q, d, Q, a, P, a); put(Q, d, P, a, P, d); }
    if (!cell(i, j - 1)) { put(Q, a, Q, bq, P, bq); put(Q, a, P, bq, P, a); }
    if (!cell(i, j + 1)) { put(Q, c, Q, d, P, d); put(Q, c, P, d, P, c); }
  }

  let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < out.length; i += 3) for (let k = 0; k < 3; k++) {
    const x = out[i + k]!;
    if (x < lo[k]!) lo[k] = x;
    if (x > hi[k]!) hi[k] = x;
  }
  return { positions: out, triangles, size: [hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!] };
}

/** Rough light-through preview: brighter where the lithophane is thinner (for the 2D view). */
export function backlitPreview(img: Gray, s: LithoSettings, maxSide = 360): ImageData | null {
  if (typeof ImageData === 'undefined') return null;
  const k = Math.min(1, maxSide / Math.max(img.w, img.h));
  const w = Math.max(1, Math.round(img.w * k)), h = Math.max(1, Math.round(img.h * k));
  const data = new Uint8ClampedArray(w * h * 4);
  const maxT = Math.max(0.2, s.maxThickness), minT = Math.min(maxT, s.minThickness);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let px = (x / Math.max(1, w - 1)) * (img.w - 1);
    if (s.mirror) px = img.w - 1 - px;
    const g = adjust(sample(img, px, (y / Math.max(1, h - 1)) * (img.h - 1)), s);
    const t = minT + (s.negative ? g : 1 - g) * (maxT - minT);
    // light falls off roughly exponentially with thickness (PLA white ≈ 0.8 mm half-depth)
    const L = Math.exp(-(t - minT) / 0.8);
    const o = (y * w + x) * 4;
    data[o] = 255 * Math.min(1, L * 1.05);
    data[o + 1] = 235 * L;
    data[o + 2] = 190 * L;
    data[o + 3] = 255;
  }
  return new ImageData(data, w, h);
}
