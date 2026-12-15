// Onshape-style version control on top of the local version history (features/project/versions.ts):
// branches with their own working copy, switch / rename / delete, three-way merge (CAD feature list,
// Model and Studio objects) with conflict reporting, version graph and document compare.
import { useAppStore } from '../store/useAppStore';
import { safeStorage } from '../settings/safeStorage';
import { captureProject, loadProjectIntoScene, type ProjectData, type StoredObject } from '../features/project/project';
import {
  deleteVersion, deleteVersionData, getVersionData, loadVersionData, meshHash, putVersionData, putVersionMeta, refreshVersions, saveVersion, setVersionBase, useVersionStore,
  type VersionMeta,
} from '../features/project/versions';
import type { CadDoc, Feature, Variable } from '../cad/types';
import type { StudioDoc, StudioMaterial, StudioObject } from '../studio/types';
import { stableEncode } from './codec';
import { restoreDocs, withDocs, type WorkspaceData } from './docs';

export interface Branch { name: string; from: string | null; createdAt: number; /** Deleted, but some of its versions stay (released or merged elsewhere). */ deleted?: boolean }
const BRANCHES = 'mesh-studio:branches';

function registry(): Branch[] {
  try {
    const v = JSON.parse((safeStorage.getItem(BRANCHES) as string | null) ?? '[]') as Branch[];
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}
const saveRegistry = (b: Branch[]) => safeStorage.setItem(BRANCHES, JSON.stringify(b));

/** Every branch: main, the registered ones and any named by a version. */
export function branches(versions = useVersionStore.getState().versions): Branch[] {
  const reg = registry();
  const out = new Map<string, Branch>([['main', { name: 'main', from: null, createdAt: 0 }]]);
  for (const b of reg) out.set(b.name, b);
  for (const v of [...versions].sort((a, b) => a.createdAt - b.createdAt)) if (!out.has(v.branch)) out.set(v.branch, { name: v.branch, from: v.parentId, createdAt: v.createdAt });
  return [...out.values()].filter((b) => !b.deleted).sort((a, b) => a.createdAt - b.createdAt);
}

export const headOf = (branch: string, versions = useVersionStore.getState().versions) =>
  versions.filter((v) => v.branch === branch).sort((a, b) => b.createdAt - a.createdAt)[0] ?? null;

const draftKey = (b: string) => `draft:${b}`;
const emptyWorkspace = (): WorkspaceData => ({ version: 1, savedAt: Date.now(), palette: [], selectedIds: [], objects: [] });

/** Current working state of everything (Model scene + CAD + Studio). */
export const captureWorkspace = () => withDocs(captureProject());

async function loadWorkspace(d: WorkspaceData) {
  loadProjectIntoScene(d, true);
  await restoreDocs(d);
}

/** Keeps the current branch's unsaved work so switching back brings it again. */
export async function saveDraft(branch = useVersionStore.getState().branch) {
  await putVersionData(draftKey(branch), await captureWorkspace());
}

/** New branch from a version; the workspace becomes that version and new versions go to the branch. */
export async function createBranch(fromVersion: string, name: string): Promise<boolean> {
  const n = name.trim();
  if (!n) return false;
  const all = await refreshVersions();
  if (branches(all).some((b) => b.name === n)) {
    useAppStore.getState().setNotice(`A branch called “${n}” already exists. Pick another name.`);
    return false;
  }
  await saveDraft();
  const data = await loadVersionData(fromVersion);
  saveRegistry([...registry().filter((b) => b.name !== n), { name: n, from: fromVersion, createdAt: Date.now() }]);
  await loadWorkspace(data);
  setVersionBase(fromVersion, n);
  useAppStore.getState().setReady(`New branch “${n}” from “${all.find((v) => v.id === fromVersion)?.name ?? 'version'}”`);
  return true;
}

/** Switches the workspace to another branch (its unsaved work, else its newest version). */
export async function switchBranch(name: string): Promise<boolean> {
  const cur = useVersionStore.getState().branch;
  if (name === cur) return true;
  const all = await refreshVersions();
  const b = branches(all).find((x) => x.name === name);
  if (!b) return false;
  await saveDraft(cur);
  const head = headOf(name, all);
  const draft = await getVersionData<WorkspaceData>(draftKey(name));
  const base = head?.id ?? b.from;
  const data = draft ?? (base ? await loadVersionData(base) : emptyWorkspace());
  await loadWorkspace(data);
  setVersionBase(base, name);
  useAppStore.getState().setReady(`Switched to branch “${name}”`);
  return true;
}

export async function renameBranch(from: string, to: string): Promise<boolean> {
  const n = to.trim();
  if (!n || from === 'main' || n === from) return false;
  const all = await refreshVersions();
  if (branches(all).some((b) => b.name === n)) {
    useAppStore.getState().setNotice(`A branch called “${n}” already exists.`);
    return false;
  }
  for (const v of all.filter((x) => x.branch === from)) await putVersionMeta({ ...v, branch: n });
  const reg = registry();
  const known = reg.some((b) => b.name === from);
  saveRegistry(known ? reg.map((b) => (b.name === from ? { ...b, name: n } : b)) : [...reg, { name: n, from: null, createdAt: Date.now() }]);
  const d = await getVersionData<WorkspaceData>(draftKey(from));
  if (d) {
    await putVersionData(draftKey(n), d);
    await deleteVersionData(draftKey(from));
  }
  if (useVersionStore.getState().branch === from) setVersionBase(useVersionStore.getState().base, n);
  await refreshVersions();
  return true;
}

/** Deletes a branch: its draft and every version of it nothing else is built on (released ones stay). */
export async function deleteBranch(name: string): Promise<{ deleted: number; kept: number } | null> {
  if (name === 'main') {
    useAppStore.getState().setNotice('The main branch cannot be deleted.');
    return null;
  }
  if (useVersionStore.getState().branch === name) {
    useAppStore.getState().setNotice('Switch to another branch before deleting this one.');
    return null;
  }
  const all = await refreshVersions();
  const alive = new Set(all.map((v) => v.id));
  const mine = new Set(all.filter((v) => v.branch === name).map((v) => v.id));
  // a version may go when it is not released and no remaining version is built on or merged from it
  const usedBy = (id: string) => all.some((v) => alive.has(v.id) && v.id !== id && (v.parentId === id || v.mergedFrom === id));
  let deleted = 0;
  for (let changed = true; changed; ) {
    changed = false;
    for (const id of [...mine]) {
      const v = all.find((x) => x.id === id)!;
      if (v.release || usedBy(id)) continue;
      mine.delete(id);
      alive.delete(id);
      await deleteVersion(id);
      deleted++;
      changed = true;
    }
  }
  const reg = registry().filter((b) => b.name !== name);
  saveRegistry(mine.size ? [...reg, { name, from: null, createdAt: Date.now(), deleted: true }] : reg);
  await deleteVersionData(draftKey(name));
  await refreshVersions();
  useAppStore.getState().setReady(`Deleted branch “${name}”: ${deleted} version${deleted === 1 ? '' : 's'} removed${mine.size ? `, ${mine.size} kept (released or used by other branches)` : ''}`);
  return { deleted, kept: mine.size };
}

// ---------------------------------------------------------------- graph

export const ancestors = (id: string, versions: VersionMeta[]) => {
  const by = new Map(versions.map((v) => [v.id, v]));
  const seen = new Map<string, number>();
  let frontier = [id];
  let d = 0;
  while (frontier.length) {
    const next: string[] = [];
    for (const x of frontier) {
      if (seen.has(x)) continue;
      seen.set(x, d);
      const v = by.get(x);
      if (v?.parentId) next.push(v.parentId);
      if (v?.mergedFrom) next.push(v.mergedFrom);
    }
    frontier = next;
    d++;
  }
  return seen;
};

/** Nearest common ancestor of two versions. */
export function commonAncestor(a: string, b: string, versions: VersionMeta[]): string | null {
  const A = ancestors(a, versions), B = ancestors(b, versions);
  let best: string | null = null;
  let score = Infinity;
  for (const [id, da] of A) {
    const db = B.get(id);
    if (db === undefined) continue;
    if (da + db < score) {
      score = da + db;
      best = id;
    }
  }
  return best;
}

export interface GraphNode { id: string; name: string; branch: string; lane: number; row: number; createdAt: number; release?: string; head: boolean; current: boolean }
export interface GraphEdge { from: string; to: string; merge: boolean }
/** Version graph layout: one lane per branch, newest row first. */
export function versionGraph(versions = useVersionStore.getState().versions) {
  const bs = branches(versions).map((b) => b.name);
  // versions of deleted branches keep a lane of their own
  for (const v of [...versions].sort((a, b) => a.createdAt - b.createdAt)) if (!bs.includes(v.branch)) bs.push(v.branch);
  const sorted = [...versions].sort((a, b) => b.createdAt - a.createdAt);
  const base = useVersionStore.getState().base;
  const nodes: GraphNode[] = sorted.map((v, row) => ({ id: v.id, name: v.name, branch: v.branch, lane: Math.max(0, bs.indexOf(v.branch)), row, createdAt: v.createdAt, ...(v.release ? { release: v.release } : {}), head: headOf(v.branch, versions)?.id === v.id, current: v.id === base }));
  const ids = new Set(versions.map((v) => v.id));
  const edges: GraphEdge[] = [];
  for (const v of versions) {
    if (v.parentId && ids.has(v.parentId)) edges.push({ from: v.parentId, to: v.id, merge: false });
    if (v.mergedFrom && ids.has(v.mergedFrom)) edges.push({ from: v.mergedFrom, to: v.id, merge: true });
  }
  return { nodes, edges, lanes: bs };
}

// ---------------------------------------------------------------- three-way merge

export type ConflictKind = 'both changed' | 'changed here, deleted there' | 'deleted here, changed there' | 'added on both';
export interface Conflict { key: string; domain: 'cad' | 'scene' | 'studio'; id: string; name: string; kind: ConflictKind }
export interface MergeSummary { fromTheirs: string[]; conflicts: Conflict[] }

/** Three-way merge of keyed records. Unresolved conflicts take `ours` unless `choices` says 'theirs'. */
function merge3<T>(
  domain: Conflict['domain'], base: T[], ours: T[], theirs: T[], id: (x: T) => string, name: (x: T) => string, eq: (a: T, b: T) => boolean,
  choices: Record<string, 'ours' | 'theirs'>, sum: MergeSummary,
): T[] {
  const B = new Map(base.map((x) => [id(x), x])), O = new Map(ours.map((x) => [id(x), x])), Th = new Map(theirs.map((x) => [id(x), x]));
  const result = new Map<string, T | null>();
  const keys = new Set([...B.keys(), ...O.keys(), ...Th.keys()]);
  const same = (a: T | undefined, b: T | undefined) => (a === undefined || b === undefined ? a === b : eq(a, b));
  for (const k of keys) {
    const b = B.get(k), o = O.get(k), t = Th.get(k);
    let pick: T | undefined;
    if (same(o, t)) pick = o;
    else if (same(b, o)) {
      pick = t;
      sum.fromTheirs.push(`${domain}: ${name((t ?? b)!)} ${t === undefined ? '(deleted)' : b === undefined ? '(added)' : '(changed)'}`);
    } else if (same(b, t)) pick = o;
    else {
      const kind: ConflictKind = b === undefined ? 'added on both' : o === undefined ? 'deleted here, changed there' : t === undefined ? 'changed here, deleted there' : 'both changed';
      const key = `${domain}:${k}`;
      sum.conflicts.push({ key, domain, id: k, name: name((o ?? t ?? b)!), kind });
      pick = choices[key] === 'theirs' ? t : o;
    }
    result.set(k, pick ?? null);
  }
  // order: ours, with theirs' new records after their predecessor in theirs
  const order = ours.map(id).filter((k) => result.get(k));
  const tOrder = theirs.map(id);
  for (let i = 0; i < tOrder.length; i++) {
    const k = tOrder[i]!;
    if (order.includes(k) || !result.get(k)) continue;
    let at = 0;
    for (let j = i - 1; j >= 0; j--) {
      const p = order.indexOf(tOrder[j]!);
      if (p >= 0) {
        at = p + 1;
        break;
      }
    }
    order.splice(at, 0, k);
  }
  for (const [k, v] of result) if (v && !order.includes(k)) order.push(k);
  const out: T[] = [];
  for (const k of order) {
    const v = result.get(k);
    if (v) out.push(v);
  }
  return out;
}

const enc = (v: unknown) => stableEncode(v);
const objKey = (o: StoredObject, palette: string[]) => enc({ ...o, positions: meshHash(o.positions, o.faceColors), faceColors: Array.from(new Set(o.faceColors)).map((c) => palette[c]), source: { ...o.source, image: undefined, litho: undefined } });

function mergeScene(base: ProjectData, ours: ProjectData, theirs: ProjectData, choices: Record<string, 'ours' | 'theirs'>, sum: MergeSummary): ProjectData {
  // objects carry palette indices: compare and merge them in one palette (ours + new colours)
  const palette = [...ours.palette];
  const remap = (p: ProjectData) => {
    const map = p.palette.map((c) => {
      const at = palette.findIndex((x) => x.toLowerCase() === c.toLowerCase());
      if (at >= 0) return at;
      palette.push(c);
      return palette.length - 1;
    });
    return p.objects.map((o) => (p === ours ? o : { ...o, faceColors: Uint16Array.from(o.faceColors, (c) => map[c] ?? 0) }));
  };
  const B = remap(base), O = remap(ours), T = remap(theirs);
  const objects = merge3('scene', B, O, T, (o) => o.id, (o) => o.name, (a, b) => objKey(a, palette) === objKey(b, palette), choices, sum);
  return { ...ours, palette, objects, selectedIds: ours.selectedIds.filter((id) => objects.some((o) => o.id === id)) };
}

function mergeCad(base: CadDoc | undefined, ours: CadDoc | undefined, theirs: CadDoc | undefined, choices: Record<string, 'ours' | 'theirs'>, sum: MergeSummary): CadDoc | undefined {
  if (!theirs) return ours;
  if (!ours) return theirs;
  const b = base && base.id === ours.id ? base : base ?? { ...ours, features: [], variables: [] };
  const features = merge3<Feature>('cad', b.features, ours.features, theirs.features, (f) => f.id, (f) => f.name, (x, y) => enc(x) === enc(y), choices, sum);
  const variables = merge3<Variable>('cad', b.variables, ours.variables, theirs.variables, (v) => `var:${v.name}`, (v) => `variable ${v.name}`, (x, y) => enc(x) === enc(y), choices, sum);
  const pick = <K extends 'material' | 'color' | 'name'>(k: K) => (ours[k] === b[k] ? theirs[k] : ours[k]);
  return { ...ours, features, variables, material: pick('material'), color: pick('color'), name: pick('name'), rollback: undefined };
}

function mergeStudio(base: StudioDoc | undefined, ours: StudioDoc | undefined, theirs: StudioDoc | undefined, choices: Record<string, 'ours' | 'theirs'>, sum: MergeSummary): StudioDoc | undefined {
  if (!theirs) return ours;
  if (!ours) return theirs;
  const b = base ?? { ...ours, objects: [], materials: [] };
  const objects = merge3<StudioObject>('studio', b.objects, ours.objects, theirs.objects, (o) => o.id, (o) => o.name, (x, y) => enc(x) === enc(y), choices, sum);
  const materials = merge3<StudioMaterial>('studio', b.materials, ours.materials, theirs.materials, (m) => `mat:${m.id}`, (m) => `material ${m.name}`, (x, y) => enc(x) === enc(y), choices, sum);
  return { ...ours, objects, materials };
}

export interface MergePlan {
  source: string;
  target: string;
  theirsHead: string;
  baseId: string | null;
  upToDate: boolean;
  summary: MergeSummary;
  /** The inputs (kept so conflicts can be re-resolved). */
  base: WorkspaceData;
  ours: WorkspaceData;
  theirs: WorkspaceData;
}

function mergeAll(p: Pick<MergePlan, 'base' | 'ours' | 'theirs'>, choices: Record<string, 'ours' | 'theirs'>) {
  const summary: MergeSummary = { fromTheirs: [], conflicts: [] };
  const scene = mergeScene(p.base, p.ours, p.theirs, choices, summary);
  const cad = mergeCad(p.base.cad, p.ours.cad, p.theirs.cad, choices, summary);
  const studio = mergeStudio(p.base.studio, p.ours.studio, p.theirs.studio, choices, summary);
  const data: WorkspaceData = { ...scene, savedAt: Date.now(), ...(cad ? { cad } : {}), ...(studio ? { studio } : {}) };
  return { data, summary };
}

/** Works out merging branch `source` into the current branch (nothing changes yet). */
export async function planMerge(source: string): Promise<MergePlan> {
  const all = await refreshVersions();
  const vs = useVersionStore.getState();
  const target = vs.branch;
  if (source === target) throw new Error('Pick another branch to merge in.');
  const head = headOf(source, all);
  if (!head) throw new Error(`Branch “${source}” has no saved versions to merge.`);
  const ours = await captureWorkspace();
  const baseId = vs.base ? commonAncestor(head.id, vs.base, all) : null;
  const base = baseId ? await loadVersionData(baseId) : emptyWorkspace();
  const theirs = await loadVersionData(head.id);
  const upToDate = baseId === head.id;
  const { summary } = mergeAll({ base, ours, theirs }, {});
  return { source, target, theirsHead: head.id, baseId, upToDate, summary, base, ours, theirs };
}

/** Applies a merge plan to the workspace and saves the merge version (second parent = source head). */
export async function commitMerge(plan: MergePlan, choices: Record<string, 'ours' | 'theirs'> = {}): Promise<{ version: VersionMeta | null; summary: MergeSummary; data: WorkspaceData }> {
  const { data, summary } = mergeAll(plan, choices);
  await loadWorkspace(data);
  const v = await saveVersion(`Merge ${plan.source} into ${plan.target}`, { mergedFrom: plan.theirsHead });
  const n = summary.conflicts.length;
  useAppStore.getState().setReady(`Merged “${plan.source}” into “${plan.target}”: ${summary.fromTheirs.length} change${summary.fromTheirs.length === 1 ? '' : 's'} taken${n ? `, ${n} conflict${n === 1 ? '' : 's'} resolved` : ''}`);
  return { version: v, summary, data };
}

// ---------------------------------------------------------------- compare

export interface DocDiffRow { name: string; kind: string; status: 'added' | 'removed' | 'changed' | 'same' | 'moved' }
function diffList<T>(a: T[], b: T[], id: (x: T) => string, name: (x: T) => string, kind: (x: T) => string): DocDiffRow[] {
  const A = new Map(a.map((x) => [id(x), x])), Bm = new Map(b.map((x) => [id(x), x]));
  const rows: DocDiffRow[] = [];
  const orderA = a.map(id).filter((k) => Bm.has(k)), orderB = b.map(id).filter((k) => A.has(k));
  for (const x of a) {
    const k = id(x);
    const y = Bm.get(k);
    if (!y) rows.push({ name: name(x), kind: kind(x), status: 'removed' });
    else rows.push({ name: name(y) === name(x) ? name(x) : `${name(x)} → ${name(y)}`, kind: kind(y), status: enc(x) !== enc(y) ? 'changed' : orderA.indexOf(k) !== orderB.indexOf(k) ? 'moved' : 'same' });
  }
  for (const y of b) if (!A.has(id(y))) rows.push({ name: name(y), kind: kind(y), status: 'added' });
  return rows;
}

/** CAD feature list and Studio object differences between two versions (or a version and now). */
export async function compareDocs(a: string, b: string | 'current') {
  const A = await loadVersionData(a);
  const B = b === 'current' ? await captureWorkspace() : await loadVersionData(b);
  const cad = diffList<Feature>(A.cad?.features ?? [], B.cad?.features ?? [], (f) => f.id, (f) => f.name, (f) => f.type);
  const vars = diffList<Variable>(A.cad?.variables ?? [], B.cad?.variables ?? [], (v) => v.name, (v) => v.name, () => 'variable');
  const studio = diffList<StudioObject>(A.studio?.objects ?? [], B.studio?.objects ?? [], (o) => o.id, (o) => o.name, (o) => o.kind ?? 'mesh');
  return { cad: [...cad, ...vars], studio };
}
