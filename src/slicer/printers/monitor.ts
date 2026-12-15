// Live printer status and camera for the connections of the send-to-printer panel.
//  * Moonraker: /printer/objects/query (print_stats, display_status, extruder, heater_bed),
//    cameras from /server/webcams/list.
//  * OctoPrint: /api/job + /api/printer, camera from /api/settings (webcam / classic webcam
//    plugin). OctoPrint reports no layer; when the printing file is the one sent from here, the
//    layer comes from the job's file position in that G-code.
//  * PrusaLink: /api/v1/status (no LAN camera: Prusa's cameras only talk to Prusa Connect).
//  * Bambu Lab: the local bridge (MQTT report for status, camera snapshot from the printer).
// The page is cross-origin isolated, so camera images are fetched (CORS) or go through the
// bridge, and shown from blob URLs.
import { DEFAULT_BRIDGE, type PrinterConnection } from './connections';

export interface AmsTray {
  id: number;
  color: string;
  type: string;
  remain?: number;
}

export interface PrinterStatus {
  state: string;
  /** 0..1 */
  progress?: number;
  layer?: number;
  layers?: number;
  nozzle?: number;
  nozzleTarget?: number;
  bed?: number;
  bedTarget?: number;
  file?: string;
  /** Seconds left. */
  remaining?: number;
  /** Bambu AMS loaded trays. */
  ams?: AmsTray[];
  /** Bambu chamber light state. */
  chamberLight?: boolean;
}

const base = (u: string) => {
  const t = u.trim().replace(/\/+$/, '');
  return /^https?:\/\//i.test(t) ? t : `http://${t}`;
};
const bridgeOf = (c: PrinterConnection) => base(c.bridge || DEFAULT_BRIDGE);

async function get(c: PrinterConnection, path: string): Promise<unknown> {
  const target = base(c.url) + path;
  const headers: Record<string, string> = {};
  if (c.apiKey) headers['X-Api-Key'] = c.apiKey;
  const bridged = c.viaBridge || (c.kind === 'prusalink' && !!c.user);
  let r: Response;
  if (!bridged) r = await fetch(target, { headers });
  else {
    const fwd: Record<string, string> = { ...headers, 'X-Target-Url': target, 'X-Target-Method': 'GET' };
    if (c.user) { fwd['X-Target-User'] = c.user; fwd['X-Target-Password'] = c.password ?? ''; }
    r = await fetch(`${bridgeOf(c)}/forward`, { method: 'POST', headers: fwd });
  }
  const text = await r.text();
  if (!r.ok) throw new Error(`HTTP ${r.status} ${text.slice(0, 120)}`.trim());
  try { return JSON.parse(text); } catch { return text; }
}

const bambuHeaders = (c: PrinterConnection): Record<string, string> => ({ 'X-Printer-Ip': c.url.replace(/^https?:\/\//, '').replace(/[:/].*$/, ''), 'X-Printer-Serial': c.serial ?? '', 'X-Access-Code': c.accessCode ?? '' });

type Num = number | undefined;
const n = (v: unknown): Num => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** Byte offsets of the ;LAYER: lines of a G-code text (OctoPrint file position → layer). */
export function layerOffsets(gcode: string): number[] {
  const out: number[] = [];
  let pos = 0;
  const enc = new TextEncoder();
  for (const line of gcode.split('\n')) {
    if (line.startsWith(';LAYER:')) out.push(pos);
    // eslint-disable-next-line no-control-regex
    pos += (/^[\x00-\x7f]*$/.test(line) ? line.length : enc.encode(line).length) + 1;
  }
  return out;
}

/** Layer (1-based) at a byte position. */
export function layerAt(offsets: number[], filepos: number): number {
  let lo = 0, hi = offsets.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (offsets[mid]! <= filepos) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Current status of a printer. `sent` = the last G-code sent to it from here (layer mapping for OctoPrint). */
export async function fetchStatus(c: PrinterConnection, sent?: { text: string; name: string } | null): Promise<PrinterStatus> {
  switch (c.kind) {
    case 'moonraker': {
      const j = (await get(c, '/printer/objects/query?print_stats&display_status&extruder&heater_bed&virtual_sdcard')) as { result?: { status?: Record<string, Record<string, unknown>> } };
      const st = j.result?.status ?? {};
      const ps = st.print_stats ?? {}, info = (ps.info ?? {}) as Record<string, unknown>;
      const progress = n(st.display_status?.progress) ?? n(st.virtual_sdcard?.progress);
      const dur = n(ps.print_duration);
      return {
        state: String(ps.state ?? 'unknown'), progress, file: ps.filename ? String(ps.filename) : undefined,
        layer: n(info.current_layer), layers: n(info.total_layer),
        nozzle: n(st.extruder?.temperature), nozzleTarget: n(st.extruder?.target), bed: n(st.heater_bed?.temperature), bedTarget: n(st.heater_bed?.target),
        remaining: progress && dur && progress > 0.01 ? (dur / progress) * (1 - progress) : undefined,
      };
    }
    case 'octoprint': {
      const job = (await get(c, '/api/job')) as { state?: string; progress?: { completion?: number; filepos?: number; printTimeLeft?: number }; job?: { file?: { name?: string } } };
      let temps: { temperature?: Record<string, { actual?: number; target?: number }> } = {};
      try { temps = (await get(c, '/api/printer')) as typeof temps; } catch { /* 409 when the printer is not connected */ }
      const file = job.job?.file?.name;
      const out: PrinterStatus = {
        state: job.state ?? 'unknown', progress: job.progress?.completion != null ? job.progress.completion / 100 : undefined, file,
        nozzle: n(temps.temperature?.tool0?.actual), nozzleTarget: n(temps.temperature?.tool0?.target), bed: n(temps.temperature?.bed?.actual), bedTarget: n(temps.temperature?.bed?.target),
        remaining: n(job.progress?.printTimeLeft),
      };
      if (sent && file && file === sent.name && job.progress?.filepos != null) {
        const offs = layerOffsets(sent.text);
        out.layer = layerAt(offs, job.progress.filepos);
        out.layers = offs.length;
      }
      return out;
    }
    case 'prusalink': {
      const j = (await get(c, '/api/v1/status')) as { printer?: { state?: string; temp_nozzle?: number; target_nozzle?: number; temp_bed?: number; target_bed?: number }; job?: { progress?: number; time_remaining?: number } };
      return { state: j.printer?.state ?? 'unknown', progress: j.job?.progress != null ? j.job.progress / 100 : undefined, nozzle: n(j.printer?.temp_nozzle), nozzleTarget: n(j.printer?.target_nozzle), bed: n(j.printer?.temp_bed), bedTarget: n(j.printer?.target_bed), remaining: n(j.job?.time_remaining) };
    }
    case 'bambu': {
      const r = await fetch(`${bridgeOf(c)}/bambu/status`, { headers: bambuHeaders(c) });
      const j = (await r.json()) as Record<string, unknown>;
      if (!r.ok) throw new Error(String(j.error ?? `HTTP ${r.status}`));
      const rem = n(j.mc_remaining_time);
      const amsUnits = (j.ams as { ams?: Array<{ id?: string | number; tray?: Array<Record<string, unknown>> }> } | undefined)?.ams ?? [];
      const ams: AmsTray[] = [];
      for (let ui = 0; ui < amsUnits.length; ui++) {
        const trays = amsUnits[ui]?.tray ?? [];
        for (let ti = 0; ti < trays.length; ti++) {
          const t = trays[ti]!;
          const rawCol = String(t.tray_color ?? '').replace(/^#/, '');
          const color = rawCol.length >= 6 ? `#${rawCol.slice(0, 6)}` : '#888888';
          const type = String(t.tray_type ?? t.tray_sub_brands ?? '').trim();
          if (type || rawCol) ams.push({ id: ui * 4 + ti, color, type: type || 'Empty', remain: n(t.remain) });
        }
      }
      const lights = (j.lights_report as Array<{ node?: string; mode?: string }> | undefined) ?? [];
      const chamberLight = lights.find((l) => l.node === 'chamber_light')?.mode === 'on';
      return {
        state: String(j.gcode_state ?? 'unknown'), progress: n(j.mc_percent) !== undefined ? n(j.mc_percent)! / 100 : undefined, layer: n(j.layer_num), layers: n(j.total_layer_num),
        nozzle: n(j.nozzle_temper), nozzleTarget: n(j.nozzle_target_temper), bed: n(j.bed_temper), bedTarget: n(j.bed_target_temper), file: j.subtask_name ? String(j.subtask_name) : undefined,
        remaining: rem !== undefined ? rem * 60 : undefined,
        ams: ams.length ? ams : undefined,
        chamberLight,
      };
    }
    case 'duet': {
      const j = (await get(c, '/rr_status?type=3')) as { status?: string; fractionPrinted?: number; currentLayer?: number; timesLeft?: { file?: number }; temps?: { bed?: { current?: number; active?: number }; current?: number[]; tools?: { active?: number[][] } } };
      const map: Record<string, string> = { I: 'Idle', P: 'Printing', S: 'Paused', A: 'Paused', C: 'Configuring', B: 'Busy', O: 'Off' };
      return {
        state: map[j.status ?? ''] ?? j.status ?? 'unknown',
        progress: n(j.fractionPrinted) !== undefined ? n(j.fractionPrinted)! / 100 : undefined,
        layer: n(j.currentLayer),
        nozzle: n(j.temps?.current?.[1]),
        nozzleTarget: n(j.temps?.tools?.active?.[0]?.[0]),
        bed: n(j.temps?.bed?.current),
        bedTarget: n(j.temps?.bed?.active),
        remaining: n(j.timesLeft?.file),
      };
    }
  }
}

/** Camera of a printer: a user-entered URL wins, otherwise what the printer's API lists. */
export async function cameraOf(c: PrinterConnection): Promise<{ snapshot?: string; stream?: string; note?: string }> {
  if (c.camera?.trim()) {
    const u = c.camera.trim();
    return /action=stream|\.mjpe?g|mjpg|stream/i.test(u) ? { stream: u } : { snapshot: u };
  }
  const host = (() => { try { const u = new URL(base(c.url)); return `${u.protocol}//${u.hostname}${u.port && u.port !== '7125' ? `:${u.port}` : ''}`; } catch { return base(c.url); } })();
  const abs = (u?: string) => (!u ? undefined : /^https?:\/\//i.test(u) ? u : `${host}${u.startsWith('/') ? '' : '/'}${u}`);
  switch (c.kind) {
    case 'moonraker': {
      const j = (await get(c, '/server/webcams/list')) as { result?: { webcams?: Array<{ name?: string; enabled?: boolean; stream_url?: string; snapshot_url?: string }> } };
      const cam = (j.result?.webcams ?? []).find((w) => w.enabled !== false);
      if (!cam) return { note: 'Moonraker lists no webcam (crowsnest / [webcam] section).' };
      return { snapshot: abs(cam.snapshot_url), stream: abs(cam.stream_url) };
    }
    case 'octoprint': {
      const j = (await get(c, '/api/settings')) as { webcam?: { webcamEnabled?: boolean; streamUrl?: string; snapshotUrl?: string }; plugins?: { classicwebcam?: { streamUrl?: string; snapshot?: string } } };
      const w = j.webcam ?? {}, cw = j.plugins?.classicwebcam ?? {};
      const stream = abs(w.streamUrl || cw.streamUrl), snapshot = abs(w.snapshotUrl || cw.snapshot);
      if (!stream && !snapshot) return { note: 'OctoPrint has no webcam configured.' };
      return { snapshot, stream };
    }
    case 'prusalink':
      return { note: 'PrusaLink has no camera on the LAN (Prusa cameras talk to Prusa Connect). Enter a camera URL in the printer settings if you have one.' };
    case 'bambu':
      return { snapshot: `${bridgeOf(c)}/bambu/camera` };
    case 'duet':
      return { note: 'Enter a webcam snapshot or MJPEG stream URL in the printer settings.' };
  }
}

/** One camera image as a blob: directly (needs CORS on the camera) or through the bridge. */
export async function snapshot(c: PrinterConnection, url: string, signal?: AbortSignal): Promise<Blob> {
  let r: Response;
  if (c.kind === 'bambu' && url.endsWith('/bambu/camera')) r = await fetch(url, { headers: bambuHeaders(c), signal, cache: 'no-store' });
  else if (c.viaBridge) r = await fetch(`${bridgeOf(c)}/camera?url=${encodeURIComponent(url)}`, { signal, cache: 'no-store' });
  else r = await fetch(url, { signal, cache: 'no-store' });
  if (!r.ok) throw new Error(`Camera: HTTP ${r.status}`);
  const b = await r.blob();
  if (!b.size) throw new Error('Camera: empty image');
  return b;
}

/** Reads an MJPEG (multipart/x-mixed-replace) stream and calls `onFrame` with each JPEG. */
export async function mjpeg(c: PrinterConnection, url: string, onFrame: (jpeg: Blob) => void, signal: AbortSignal): Promise<void> {
  const r = c.viaBridge ? await fetch(`${bridgeOf(c)}/camera?url=${encodeURIComponent(url)}`, { signal }) : await fetch(url, { signal });
  if (!r.ok || !r.body) throw new Error(`Camera stream: HTTP ${r.status}`);
  const reader = r.body.getReader();
  let buf = new Uint8Array(0);
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const joined = new Uint8Array(buf.length + value.length);
    joined.set(buf);
    joined.set(value, buf.length);
    buf = joined;
    // JPEG frames: FF D8 … FF D9
    for (;;) {
      let s = -1, e = -1;
      for (let i = 0; i + 1 < buf.length; i++) if (buf[i] === 0xff && buf[i + 1] === 0xd8) { s = i; break; }
      if (s < 0) { buf = buf.slice(Math.max(0, buf.length - 1)); break; }
      for (let i = s + 2; i + 1 < buf.length; i++) if (buf[i] === 0xff && buf[i + 1] === 0xd9) { e = i + 2; break; }
      if (e < 0) { buf = buf.slice(s); break; }
      onFrame(new Blob([buf.slice(s, e)], { type: 'image/jpeg' }));
      buf = buf.slice(e);
    }
  }
}
