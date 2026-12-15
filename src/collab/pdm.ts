// Release management actions: items, release candidates (submit → approve / reject), revisions,
// obsolete, read-only guards for released items, where-used and the BOM export.
import { useAppStore } from '../store/useAppStore';
import { useSceneStore } from '../store/useSceneStore';
import type { SceneObject } from '../scene/types';
import type { CadDoc } from '../cad/types';
import { saveBlob } from '../features/export/writers';
import { stableEncode, hashString } from './codec';
import { me } from './identity';
import { cadStore, onCadLoaded } from './docs';
import { isLocked, itemByKey, nextRevision, usePdm, STATE_LABEL, type ItemKind, type PdmItem, type PropertyCard } from './pdmStore';

const now = () => Date.now();
const emptyCard = (): PropertyCard => ({ description: '', material: '', vendor: '', custom: [] });

function put(item: PdmItem) {
  const s = usePdm.getState();
  const i = s.items.findIndex((x) => x.key === item.key);
  usePdm.setState({ items: i >= 0 ? s.items.map((x) => (x.key === item.key ? item : x)) : [...s.items, item] });
  return item;
}
function patch(key: string, p: Partial<PdmItem>): PdmItem | null {
  const it = itemByKey(key);
  if (!it) return null;
  return put({ ...it, ...p, updatedAt: Math.max(now(), it.updatedAt + 1), updatedBy: me().id });
}

/** The item for a CAD document or a Model object (created with the next part number). */
export function ensureItem(kind: ItemKind, refId: string, name: string): PdmItem {
  const key = `${kind}:${refId}`;
  const have = itemByKey(key);
  if (have) return have;
  const s = usePdm.getState();
  const partNumber = `${s.prefix}${String(s.next).padStart(5, '0')}`;
  usePdm.setState({ next: s.next + 1 });
  return put({ key, kind, refId, name, partNumber, revision: '', state: 'inwork', props: emptyCard(), history: [], updatedAt: now(), updatedBy: me().id });
}

export function updateCard(key: string, p: Partial<PropertyCard> & { partNumber?: string; name?: string }) {
  const it = itemByKey(key);
  if (!it) return null;
  if (isLocked(it) && (p.partNumber !== undefined || p.description !== undefined || p.material !== undefined || p.vendor !== undefined || p.custom !== undefined)) {
    useAppStore.getState().setNotice(`${it.partNumber} is ${STATE_LABEL[it.state].toLowerCase()}: its properties are frozen. Revise it first.`);
    return null;
  }
  const { partNumber, name, ...props } = p;
  return patch(key, { ...(partNumber !== undefined ? { partNumber } : {}), ...(name !== undefined ? { name } : {}), props: { ...it.props, ...props } });
}

// ---------------------------------------------------------------- content fingerprints

async function contentOf(it: PdmItem): Promise<unknown> {
  if (it.kind === 'cad') {
    const d = (await cadStore()).useCadStore.getState().doc;
    return d.id === it.refId ? cadContent(d) : null;
  }
  const o = useSceneStore.getState().objects.find((x) => x.id === it.refId);
  return o ? objContent(o) : null;
}
const cadContent = (d: CadDoc) => ({ features: d.features, variables: d.variables, material: d.material, configs: d.configs ?? null, activeConfig: d.activeConfig ?? null });
const fcIds = new WeakMap<Uint16Array, number>();
let fcN = 0;
const fcId = (a: Uint16Array) => fcIds.get(a) ?? (fcIds.set(a, ++fcN), fcN);
const objContent = (o: SceneObject) => ({ g: o.geometry.uuid, c: fcId(o.faceColors), position: o.position, rotation: o.rotation, scale: o.scale, name: o.name });

// ---------------------------------------------------------------- lifecycle

/** Release candidate: In work → Pending (locked) with the approver who has to sign. */
export function submitForRelease(keys: string[], approver: string, notes: string): PdmItem[] {
  const out: PdmItem[] = [];
  for (const k of keys) {
    const it = itemByKey(k);
    if (!it || it.state !== 'inwork') continue;
    const next = patch(k, { state: 'pending', candidate: { requestedBy: me().name, approver: approver.trim(), notes: notes.trim(), at: now() } });
    if (next) out.push(next);
  }
  return out;
}

/** Approves a pending release: next revision letter, Released, frozen version saved. */
export async function approveRelease(keys: string[], approver: string, notes = ''): Promise<PdmItem[]> {
  const who = approver.trim();
  if (!who) {
    useAppStore.getState().setNotice('Enter the approver name to release.');
    return [];
  }
  const out: PdmItem[] = [];
  const { saveVersion } = await import('../features/project/versions');
  for (const k of keys) {
    const it = itemByKey(k);
    if (!it || (it.state !== 'pending' && it.state !== 'inwork')) continue;
    const revision = nextRevision(it.history.filter((h) => h.state === 'released').at(-1)?.revision ?? '');
    const frozen = hashString(stableEncode(await contentOf(it)));
    const v = await saveVersion(`${it.partNumber} rev ${revision}`, { release: `${it.partNumber} rev ${revision}` });
    const n = it.candidate?.notes ? `${it.candidate.notes}${notes ? ` / ${notes}` : ''}` : notes;
    const next = patch(k, { state: 'released', revision, frozen, candidate: undefined, history: [...it.history, { revision, state: 'released', at: now(), by: who, notes: n, ...(v ? { versionId: v.id } : {}) }] });
    if (next) out.push(next);
  }
  if (out.length) useAppStore.getState().setReady(`Released ${out.map((i) => `${i.partNumber} rev ${i.revision}`).join(', ')}`);
  return out;
}

export function rejectRelease(keys: string[], by: string, notes = '') {
  for (const k of keys) {
    const it = itemByKey(k);
    if (!it || it.state !== 'pending') continue;
    patch(k, { state: 'inwork', candidate: undefined, history: [...it.history, { revision: it.revision, state: 'inwork', at: now(), by: by.trim() || me().name, notes: `Rejected${notes ? `: ${notes}` : ''}` }] });
  }
}

/** Revise a released item: back to In work; its next release gets the next letter. */
export function reviseItem(key: string) {
  const it = itemByKey(key);
  if (!it || it.state !== 'released') return null;
  return patch(key, { state: 'inwork', frozen: undefined, history: [...it.history, { revision: it.revision, state: 'inwork', at: now(), by: me().name, notes: `Revision after ${it.revision}` }] });
}

export function obsoleteItem(key: string, notes = '') {
  const it = itemByKey(key);
  if (!it || it.state !== 'released') return null;
  return patch(key, { state: 'obsolete', history: [...it.history, { revision: it.revision, state: 'obsolete', at: now(), by: me().name, notes }] });
}

// ---------------------------------------------------------------- read-only guards

let warned = 0;
function blocked(it: PdmItem) {
  if (Date.now() - warned < 400) return;
  warned = Date.now();
  useAppStore.getState().setNotice(`${it.partNumber}${it.revision ? ` rev ${it.revision}` : ''} is ${STATE_LABEL[it.state].toLowerCase()} and read-only. Revise it (Cloud ▸ Release) to change it.`);
}

let guarding = false;
function guardCad() {
  onCadLoaded((m) => {
    m.useCadStore.subscribe((s, p) => {
      if (guarding || s.doc === p.doc || s.doc.id !== p.doc.id) return;
      const it = itemByKey(`cad:${s.doc.id}`);
      if (!isLocked(it)) return;
      // rolling the history bar back to look is fine; content changes are not
      if (stableEncode(cadContent(s.doc)) === stableEncode(cadContent(p.doc))) return;
      guarding = true;
      try {
        m.useCadStore.setState({ doc: p.doc, past: p.past, future: p.future });
      } finally {
        guarding = false;
      }
      blocked(it!);
    });
  });
}

function guardScene() {
  useSceneStore.subscribe((s, p) => {
    if (guarding || s.objects === p.objects) return;
    const locked = usePdm.getState().items.filter((i) => i.kind === 'object' && isLocked(i));
    if (!locked.length) return;
    const cur = new Map(s.objects.map((o) => [o.id, o]));
    let hit: PdmItem | null = null;
    let objects = s.objects;
    for (const it of locked) {
      const before = p.objects.find((o) => o.id === it.refId);
      if (!before) continue;
      const after = cur.get(it.refId);
      if (after === before) continue;
      if (after && stableEncode(objContent(after)) === stableEncode(objContent(before)) && after.visible === before.visible) continue;
      hit = it;
      if (after) objects = objects.map((o) => (o.id === it.refId ? before : o));
      else {
        const at = p.objects.indexOf(before);
        objects = [...objects.slice(0, at), before, ...objects.slice(at)];
      }
    }
    if (!hit) return;
    guarding = true;
    try {
      const same = objects.length === p.objects.length && objects.every((o, i) => o === p.objects[i]);
      useSceneStore.setState(same ? { objects: p.objects, past: p.past, future: p.future, selectedIds: p.selectedIds } : { objects });
    } finally {
      guarding = false;
    }
    blocked(hit);
  });
}

let started = false;
export function startGuards() {
  if (started) return;
  started = true;
  guardCad();
  guardScene();
  // released CAD parts need the CAD store watched even before its tab opens
  if (usePdm.getState().items.some((i) => i.kind === 'cad' && isLocked(i))) void cadStore();
  usePdm.subscribe((s, p) => {
    if (s.items !== p.items && s.items.some((i) => i.kind === 'cad' && isLocked(i))) void cadStore();
  });
}

// ---------------------------------------------------------------- where used, BOM

export interface WhereUsedRow { where: string; kind: 'assembly' | 'model' | 'version'; qty: number }

/** Assemblies (and Model objects, versions) that use a CAD part. */
export async function whereUsed(key: string): Promise<WhereUsedRow[]> {
  const it = itemByKey(key);
  if (!it) return [];
  const rows: WhereUsedRow[] = [];
  if (it.kind === 'cad') {
    const { useAsm } = await import('../cad/assembly/store');
    const asm = useAsm.getState().asm;
    for (const part of asm.parts.filter((p) => p.doc.id === it.refId)) {
      const qty = asm.instances.filter((i) => i.partId === part.id).length;
      rows.push({ where: `Assembly: ${part.name}`, kind: 'assembly', qty });
    }
    const objs = useSceneStore.getState().objects.filter((o) => o.source.cad?.docId === it.refId || (o.source.cad?.doc as CadDoc | undefined)?.id === it.refId);
    if (objs.length) rows.push({ where: `Model scene: ${objs.map((o) => o.name).join(', ')}`, kind: 'model', qty: objs.length });
  } else {
    const o = useSceneStore.getState().objects.find((x) => x.id === it.refId);
    if (o) rows.push({ where: `Model scene: ${o.name}`, kind: 'model', qty: 1 });
  }
  for (const h of it.history) if (h.versionId) rows.push({ where: `Version: ${it.partNumber} rev ${h.revision}`, kind: 'version', qty: 1 });
  return rows;
}

const csv = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** BOM of the assembly (or the items list when there is no assembly) with the card properties. */
export async function bomRows(): Promise<string[][]> {
  const { useAsm } = await import('../cad/assembly/store');
  const asm = useAsm.getState().asm;
  const customKeys = [...new Set(usePdm.getState().items.flatMap((i) => i.props.custom.map((c) => c.key)))];
  const head = ['Item', 'Part number', 'Revision', 'State', 'Name', 'Description', 'Material', 'Vendor', 'Qty', ...customKeys];
  const rows: string[][] = [head];
  const row = (n: number, it: PdmItem | undefined, name: string, qty: number, mat = '') => [
    String(n), it?.partNumber ?? '', it?.revision ?? '', it ? STATE_LABEL[it.state] : '', name, it?.props.description ?? '', it?.props.material || mat, it?.props.vendor ?? '', String(qty),
    ...customKeys.map((k) => it?.props.custom.find((c) => c.key === k)?.value ?? ''),
  ];
  if (asm.parts.length) {
    asm.parts.forEach((p, i) => rows.push(row(i + 1, itemByKey(`cad:${p.doc.id}`), p.name, asm.instances.filter((x) => x.partId === p.id).length, p.doc.material)));
  } else {
    usePdm.getState().items.forEach((it, i) => rows.push(row(i + 1, it, it.name, 1)));
  }
  return rows;
}

export async function exportBom() {
  const rows = await bomRows();
  saveBlob('bom.csv', new Blob([rows.map((r) => r.map(csv).join(',')).join('\n')], { type: 'text/csv' }));
}
