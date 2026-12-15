// Node-tree evaluator: lazy, per-node memoised evaluation with node groups (nested trees with their
// own interface) and repeat zones (a sub-graph run N times with its state fed back).
import { EMPTY, type Geometry } from './geometry';
import { constF, isField, num1, vec1, type Field } from './fields';
import { GEO_NODES, socketsOf, toSocket, unlinkedValue, type Exec, type GeoEnv, type SockDef, type Val } from './defs';
import { NeedWasm } from './manifold';
import type { GItem, GeoLink, GeoNode, GeoTree } from './types';

export interface ViewerResult { geo: Geometry; value: Field | null; domain: string; node: string }
export interface RunResult {
  outputs: Record<string, Val>;
  viewer: ViewerResult | null;
  /** Node errors by node path ("group node id/inner id"). */
  errors: Map<string, string>;
}

const MAX_DEPTH = 16;
const MAX_ITER = 10000;

export const itemsOf = (n: GeoNode): GItem[] =>
  Array.isArray(n.values.items) && n.values.items.length && typeof n.values.items[0] === 'object' ? (n.values.items as GItem[]) : [{ name: 'Geometry', type: 'geometry' }];

class Scope {
  private cache = new Map<string, Record<string, Val>>();
  private visiting = new Set<string>();
  constructor(
    readonly run: TreeRun,
    readonly parent: Scope | null,
    readonly zone: Set<string> | null,
    readonly rin: string | null,
    readonly rinOut: Record<string, Val> | null,
  ) {}

  out(id: string): Record<string, Val> {
    if (this.rin === id && this.rinOut) return this.rinOut;
    if (this.parent && this.zone && !this.zone.has(id)) return this.parent.out(id);
    const hit = this.cache.get(id);
    if (hit) return hit;
    const n = this.run.byId.get(id);
    if (!n) return {};
    if (this.visiting.has(id)) throw new Error('Node tree has a loop');
    this.visiting.add(id);
    let r: Record<string, Val>;
    try {
      r = this.run.exec(n, this);
    } catch (e) {
      if (e instanceof NeedWasm) throw e;
      this.run.errors.set(this.run.path + id, e instanceof Error ? e.message : String(e));
      r = {};
    } finally {
      this.visiting.delete(id);
    }
    this.cache.set(id, r);
    return r;
  }

  links(n: GeoNode, sock: string): GeoLink[] {
    return this.run.linksTo.get(`${n.id}|${sock}`) ?? [];
  }

  input(n: GeoNode, s: SockDef): Val {
    const ls = this.links(n, s.name);
    const l = ls[ls.length - 1];
    if (!l || !this.run.byId.has(l.from)) return unlinkedValue(s, n.values[s.name]);
    return toSocket(this.out(l.from)[l.out], s.type);
  }

  inputs(n: GeoNode, s: SockDef): Val[] {
    return this.links(n, s.name).filter((l) => this.run.byId.has(l.from)).map((l) => toSocket(this.out(l.from)[l.out], s.type));
  }
}

class TreeRun {
  readonly byId = new Map<string, GeoNode>();
  readonly linksTo = new Map<string, GeoLink[]>();
  private sockCache = new Map<string, ReturnType<typeof socketsOf>>();
  constructor(
    readonly tree: GeoTree,
    readonly env: GeoEnv,
    readonly groupInputs: Record<string, Val>,
    readonly path: string,
    readonly depth: number,
    readonly errors: Map<string, string>,
  ) {
    for (const n of tree.nodes) this.byId.set(n.id, n);
    for (const l of tree.links) {
      const k = `${l.to}|${l.in}`;
      const a = this.linksTo.get(k);
      if (a) a.push(l); else this.linksTo.set(k, [l]);
    }
  }

  sockets(n: GeoNode) {
    let s = this.sockCache.get(n.id);
    if (!s) { s = socketsOf(n, this.tree, this.env.trees); this.sockCache.set(n.id, s); }
    return s;
  }

  /** Nodes reachable downstream of `from` without passing `stop` (a repeat zone's body). */
  zone(from: string, stop: string): Set<string> {
    const out = new Set<string>();
    const stack = [from];
    while (stack.length) {
      const id = stack.pop()!;
      for (const l of this.tree.links) {
        if (l.from !== id || l.to === stop || out.has(l.to)) continue;
        out.add(l.to);
        stack.push(l.to);
      }
    }
    out.delete(from);
    return out;
  }

  exec(n: GeoNode, scope: Scope): Record<string, Val> {
    const socks = this.sockets(n);
    const sockOf = (name: string): SockDef => socks.inputs.find((s) => s.name === name) ?? { name, type: 'float' };
    switch (n.type) {
      case 'group_input': {
        const out: Record<string, Val> = {};
        for (const s of socks.outputs) out[s.name] = s.name in this.groupInputs ? toSocket(this.groupInputs[s.name], s.type) : unlinkedValue(s, undefined);
        return out;
      }
      case 'group_output':
      case 'viewer':
        return {};
      case 'group': {
        const sub = this.env.trees.get(String(n.values.tree ?? ''));
        if (!sub || this.depth >= MAX_DEPTH) throw new Error(sub ? 'Node groups are nested too deeply' : 'Missing node group');
        const ins: Record<string, Val> = {};
        for (const s of socks.inputs) ins[s.name] = scope.input(n, s);
        return new TreeRun(sub, this.env, ins, `${this.path}${n.id}/`, this.depth + 1, this.errors).groupOutputs();
      }
      case 'repeat_in': {
        const out: Record<string, Val> = { Iteration: constF('int', 0) };
        for (const s of socks.inputs.slice(1)) out[s.name] = scope.input(n, s);
        return out;
      }
      case 'repeat_out': {
        const rin = this.byId.get(String(n.values.pair ?? ''));
        if (!rin || rin.type !== 'repeat_in') throw new Error('Repeat Output has no Repeat Input');
        const its = itemsOf(n);
        const rs = this.sockets(rin);
        const iters = Math.max(0, Math.min(MAX_ITER, Math.round(num1(scope.input(rin, rs.inputs[0]!) as Field))));
        let state = its.map((it) => scope.input(rin, { name: it.name, type: it.type }));
        const body = this.zone(rin.id, n.id);
        for (let i = 0; i < iters; i++) {
          const rinOut: Record<string, Val> = { Iteration: constF('int', i) };
          its.forEach((it, k) => { rinOut[it.name] = state[k]!; });
          const sub = new Scope(this, scope, body, rin.id, rinOut);
          state = its.map((it) => sub.input(n, { name: it.name, type: it.type }));
        }
        const out: Record<string, Val> = {};
        its.forEach((it, k) => { out[it.name] = state[k]!; });
        return out;
      }
    }
    const def = GEO_NODES[n.type];
    if (!def) throw new Error(`Unknown node "${n.type}"`);
    const memo = new Map<string, Val>();
    const get = (name: string) => {
      if (!memo.has(name)) memo.set(name, scope.input(n, sockOf(name)));
      return memo.get(name)!;
    };
    const fieldOf = (name: string): Field => {
      const v = get(name);
      return isField(v) ? v : constF('float', 0);
    };
    const x: Exec = {
      node: n,
      uid: `${this.path}${n.id}`,
      env: this.env,
      opt: (k) => {
        const o = def.options?.find((d) => d.key === k);
        return typeof n.values[k] === 'string' ? String(n.values[k]) : (o?.def ?? '');
      },
      geo: (name) => { const v = get(name); return v && typeof v === 'object' && !isField(v) ? v : EMPTY; },
      geos: (name) => scope.inputs(n, sockOf(name)).map((v) => (v && typeof v === 'object' && !isField(v) ? v : EMPTY)),
      f: fieldOf,
      num: (name) => num1(fieldOf(name)),
      vec: (name) => vec1(fieldOf(name)),
      bool: (name) => num1(fieldOf(name)) !== 0,
      str: (name) => { const v = get(name); return typeof v === 'string' ? v : ''; },
      raw: get,
    };
    return def.exec(x);
  }

  root = new Scope(this, null, null, null, null);

  groupOutputs(): Record<string, Val> {
    const out = this.tree.nodes.find((n) => n.type === 'group_output');
    const res: Record<string, Val> = {};
    if (!out) return res;
    for (const s of this.sockets(out).inputs) res[s.name] = this.root.input(out, s);
    return res;
  }

  viewer(): ViewerResult | null {
    const v = this.tree.nodes.find((n) => n.type === 'viewer' && n.values.active === true);
    if (!v) return null;
    const socks = this.sockets(v);
    const g = this.root.input(v, socks.inputs[0]!);
    const linked = (this.linksTo.get(`${v.id}|Value`) ?? []).length > 0;
    const val = linked ? this.root.input(v, socks.inputs[1]!) : null;
    return { geo: g && typeof g === 'object' && !isField(g) ? g : EMPTY, value: val && isField(val) ? val : null, domain: typeof v.values.domain === 'string' ? v.values.domain : 'Auto', node: v.id };
  }
}

/** Runs a tree with values for its interface inputs (by name). */
export function runTree(tree: GeoTree, env: GeoEnv, inputs: Record<string, Val>, opts: { viewer?: boolean } = {}): RunResult {
  const errors = new Map<string, string>();
  const r = new TreeRun(tree, env, inputs, '', 0, errors);
  const outputs = r.groupOutputs();
  let viewer: ViewerResult | null = null;
  if (opts.viewer) {
    try { viewer = r.viewer(); } catch (e) { if (e instanceof NeedWasm) throw e; }
  }
  return { outputs, viewer, errors };
}

/** Would linking from → to make a loop (repeat zones are evaluated separately, so plain DAG check). */
export function geoMakesCycle(t: GeoTree, from: string, to: string): boolean {
  if (from === to) return true;
  const next = new Map<string, string[]>();
  for (const l of t.links) next.set(l.from, [...(next.get(l.from) ?? []), l.to]);
  const stack = [to];
  const seen = new Set<string>();
  while (stack.length) {
    const n = stack.pop()!;
    if (n === from) return true;
    if (seen.has(n)) continue;
    seen.add(n);
    stack.push(...(next.get(n) ?? []));
  }
  return false;
}

/** Trees used (directly or through nested groups) by a tree. */
export function usedTrees(t: GeoTree, trees: Map<string, GeoTree>, acc = new Set<string>()): Set<string> {
  for (const n of t.nodes) {
    if (n.type !== 'group') continue;
    const id = String(n.values.tree ?? '');
    if (acc.has(id)) continue;
    acc.add(id);
    const sub = trees.get(id);
    if (sub) usedTrees(sub, trees, acc);
  }
  return acc;
}
