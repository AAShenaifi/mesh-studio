// CuraEngine runner shared by the worker and the Node tests.
import { DEF_TEXT } from '../settings/defs';

export interface SliceMesh {
  name: string;
  extruder: number;
  /** Binary STL in bed-centred coordinates (CuraEngine adds half the bed size). */
  stl: ArrayBuffer;
  settings?: Array<[string, string]>;
  /** Mesh group (sequential printing: groups print one after another). */
  group?: number;
}

export interface SliceJob {
  extruderCount: number;
  global: Array<[string, string]>;
  extruders: Array<Array<[string, string]>>;
  meshes: SliceMesh[];
}

export interface SliceMetadata {
  flavor: string;
  printTime: number;
  material: number[];
}

type EngineModule = {
  FS: { mkdir(p: string): void; writeFile(p: string, d: string | Uint8Array): void; readFile(p: string, o?: { encoding: 'utf8' }): Uint8Array | string };
  callMain(args: string[]): number;
};

const g = globalThis as unknown as Record<string, unknown>;
let lastMeta: SliceMetadata | null = null;
let cachedWasmModule: WebAssembly.Module | null = null;

async function createCuraInstance(
  factory: (o: Record<string, unknown>) => Promise<EngineModule>,
  log: string[],
): Promise<EngineModule> {
  const baseOpts = () => ({
    noInitialRun: true,
    print: (t: string) => log.push(t),
    printErr: (t: string) => log.push(t),
    quit: (status: number, err?: Error) => {
      throw err ?? new Error(`CuraEngine exited with code ${status}`);
    },
  });

  if (cachedWasmModule) {
    const mod = cachedWasmModule;
    return factory({
      ...baseOpts(),
      instantiateWasm: (imports: WebAssembly.Imports, receive: (inst: WebAssembly.Instance) => void) => {
        WebAssembly.instantiate(mod, imports).then((inst) => receive(inst));
        return {};
      },
    });
  }

  // First call: compile once and cache the WebAssembly.Module so repeated slices
  // (such as Fastest's 8-pass sweep) never re-decode/re-compile 1.25 MB of WASM.
  // Retry up to 4 times if a transient browser/memory CompileError occurs.
  let lastErr: unknown;
  for (let attempt = 0; attempt < 4; attempt++) {
    const origInstantiate = WebAssembly.instantiate;
    try {
      (WebAssembly as unknown as { instantiate: typeof WebAssembly.instantiate }).instantiate = (async (
        first: BufferSource | WebAssembly.Module,
        imports?: WebAssembly.Imports,
      ) => {
        const res = await origInstantiate.call(WebAssembly, first as never, imports);
        if (res && typeof res === 'object' && 'module' in res && res.module instanceof WebAssembly.Module) {
          cachedWasmModule = res.module;
        }
        return res;
      }) as typeof WebAssembly.instantiate;
      return await factory(baseOpts());
    } catch (e) {
      lastErr = e;
      const msg = e instanceof Error ? e.message : String(e);
      if (!/CompileError|WebAssembly\.instantiate/i.test(msg) || attempt === 3) throw e;
    } finally {
      (WebAssembly as unknown as { instantiate: typeof WebAssembly.instantiate }).instantiate = origInstantiate;
    }
  }
  throw lastErr;
}

export async function runCura(CuraEngine: (o: Record<string, unknown>) => Promise<unknown>, job: SliceJob, progress: (p: number) => void) {
  const log: string[] = [];
  g['cura-wasm-progress-callback'] = (p: number) => progress(p);
  // (flavor, print time s, material 1 mm³, material 2 mm³, nozzle, total mm³)
  g['cura-wasm-metadata-callback'] = (flavor: string, printTime: number, m0: number, m1: number) => {
    lastMeta = { flavor, printTime, material: [m0, m1] };
  };
  lastMeta = null;
  const factory = CuraEngine as unknown as (o: Record<string, unknown>) => Promise<EngineModule>;
  const m = await createCuraInstance(factory, log);
  m.FS.mkdir('/d');
  m.FS.writeFile('/d/fdmprinter.def.json', DEF_TEXT.fdmprinter);
  m.FS.writeFile('/d/fdmextruder.def.json', DEF_TEXT.fdmextruder);
  const trains: Record<string, string> = {};
  for (let i = 0; i < job.extruderCount; i++) {
    trains[String(i)] = `ms_extruder_${i}`;
    m.FS.writeFile(
      `/d/ms_extruder_${i}.def.json`,
      JSON.stringify({ version: 2, name: `Extruder ${i + 1}`, inherits: 'fdmextruder', metadata: { machine: 'ms_printer', position: String(i) }, overrides: { extruder_nr: { default_value: i } } }),
    );
  }
  m.FS.writeFile(
    '/d/ms_printer.def.json',
    JSON.stringify({ version: 2, name: 'Mesh Studio printer', inherits: 'fdmprinter', metadata: { machine_extruder_trains: trains }, overrides: { machine_extruder_count: { default_value: job.extruderCount } } }),
  );
  const args = ['slice', '-p', '-j', '/d/ms_printer.def.json'];
  const put = (kv: Array<[string, string]>) => {
    for (const [k, v] of kv) args.push('-s', `${k}=${v}`);
  };
  put(job.global);
  job.extruders.forEach((kv, i) => {
    args.push(`-e${i}`);
    put(kv);
  });
  job.meshes.forEach((mesh, i) => {
    // a new mesh group: the engine slices the groups so far, then appends the next ones
    if (i > 0 && (mesh.group ?? 0) !== (job.meshes[i - 1]!.group ?? 0)) args.push('--next');
    const path = `/mesh_${i}.stl`;
    m.FS.writeFile(path, new Uint8Array(mesh.stl));
    args.push(`-e${Math.min(job.extruderCount - 1, Math.max(0, mesh.extruder))}`, '-l', path);
    put([['extruder_nr', String(mesh.extruder)], ...(mesh.settings ?? [])]);
  });
  args.push('-o', '/out.gcode');
  try {
    m.callMain(args);
  } catch (err) {
    // CuraEngine calls exit(0) on success in some builds
    if (!(err instanceof Error && /code 0\b/.test(err.message)) && !/ExitStatus/.test(String((err as Error)?.name))) {
      const tail = log.filter((l) => /error/i.test(l)).slice(-5).join(' ');
      throw new Error(`${err instanceof Error ? err.message : String(err)} ${tail}`.trim());
    }
  }
  let bytes: Uint8Array;
  try {
    bytes = m.FS.readFile('/out.gcode') as Uint8Array;
  } catch {
    const tail = log.filter((l) => /error|warn/i.test(l)).slice(-6).join('\n');
    throw new Error(`The slicer produced no G-code. ${tail}`);
  }
  return { bytes, log, meta: lastMeta };
}

