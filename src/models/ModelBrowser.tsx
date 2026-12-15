import { useCallback, useEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { create } from 'zustand';
import { openFiles } from '../loaders/openFiles';
import { formatBytes } from '../loaders/formats';
import { useAppStore } from '../store/useAppStore';
import { useSceneStore } from '../store/useSceneStore';
import { Ico } from '../ui/Ico';
import { CloseIcon } from '../ui/icons';

interface Item { title: string; by: string; file: string; size: number; licence: string; url: string; page: string; image: string }
interface Arrival { name: string; size: number; time: number }

/** `since` is the server's clock when the browser was opened: only newer downloads are offered. */
export const useModelBrowser = create<{ open: boolean; since: number; folder: string; auto: boolean; q: string; seen: string[] }>()(() => ({ open: false, since: 0, folder: 'Downloads', auto: true, q: '', seen: [] }));
export const openModelBrowser = () => useModelBrowser.setState({ open: true });

const LIBRARIES: Array<[string, string, string]> = [
  ['freecad', 'FreeCAD parts', 'Screws, bearings, motors, profiles, electronics: exact STEP parts. CC BY 3.0.'],
  ['nasa', 'NASA', 'Spacecraft, rovers, landing sites.'],
  ['smithsonian', 'Smithsonian', 'Museum scans: fossils, skulls, sculptures, aircraft. Files can be large.'],
  ['voron', 'Voron', 'Printed parts of the Voron 2 printer. GPL-3.0.'],
  ['github', 'GitHub project', 'Any public project that has model files.'],
];

const SITES: Array<{ name: string; url: (q: string) => string }> = [
  { name: 'MakerWorld', url: (q) => (q ? `https://makerworld.com/en/search/models?keyword=${q}` : 'https://makerworld.com/en') },
  { name: 'Printables', url: (q) => (q ? `https://www.printables.com/search/models?q=${q}` : 'https://www.printables.com/model') },
  { name: 'Thingiverse', url: (q) => (q ? `https://www.thingiverse.com/search?q=${q}&type=things` : 'https://www.thingiverse.com') },
  { name: 'Thangs', url: (q) => (q ? `https://thangs.com/search/${q}?scope=all` : 'https://thangs.com') },
  { name: 'GrabCAD', url: (q) => (q ? `https://grabcad.com/library?page=1&query=${q}` : 'https://grabcad.com/library') },
  { name: 'Cults', url: (q) => (q ? `https://cults3d.com/en/search?q=${q}` : 'https://cults3d.com/en') },
  { name: 'MyMiniFactory', url: (q) => (q ? `https://www.myminifactory.com/search/?query=${q}` : 'https://www.myminifactory.com') },
  { name: 'Sketchfab', url: (q) => (q ? `https://sketchfab.com/search?q=${q}&type=models&features=downloadable` : 'https://sketchfab.com') },
  { name: 'Yeggi (many sites)', url: (q) => (q ? `https://www.yeggi.com/q/${q}/` : 'https://www.yeggi.com') },
];

const btn = 'rounded-ui-sm border border-line bg-surface-2 px-2.5 py-1.5 text-[12.5px] font-semibold hover:bg-surface-3 disabled:opacity-45';
const primary = 'rounded-ui-sm bg-accent px-3 py-1.5 text-[12.5px] font-extrabold text-white hover:opacity-90 disabled:opacity-45';
const inp = 'rounded-ui-sm border border-line bg-surface-2 px-2.5 py-1.5 text-[13px]';

const ONLY_HERE = 'The model browser works in the Mesh Studio program on this PC.';
const call = async (body: object) => {
  try { return await fetch('/w50/models', { method: 'POST', headers: { 'X-W50': '1' }, body: JSON.stringify(body) }); } catch { throw new Error('The local program is not running.'); }
};

async function ask<T>(body: object): Promise<T> {
  const r = await call(body);
  if (!r.headers.get('Content-Type')?.includes('json')) throw new Error(ONLY_HERE);
  const j = (await r.json()) as { ok: boolean; errors?: string[] };
  if (!j.ok) throw new Error(j.errors?.join(' ') || 'That did not work.');
  return j as T;
}

/** Gets one file through the local program and adds it to the Model workspace. Returns what was added. */
async function bring(body: object): Promise<string> {
  const r = await call(body);
  if (r.headers.get('Content-Type')?.includes('json')) throw new Error(((await r.json()) as { errors: string[] }).errors.join(' '));
  if (!r.ok) throw new Error(ONLY_HERE);
  const name = decodeURIComponent(r.headers.get('X-File-Name') ?? 'model');
  const before = useSceneStore.getState().objects.length;
  useAppStore.getState().setWorkspace('model');
  await openFiles([new File([await r.blob()], name)]);
  const n = useSceneStore.getState().objects.length - before;
  if (n <= 0) throw new Error(`${name} could not be opened. The file may be a kind the app cannot read.`);
  return `${name} added (${n === 1 ? '1 object' : `${n} objects`}).`;
}

/** The site in its own window, on the right of the screen so the app stays visible beside it. */
function openSite(url: string) {
  const w = Math.round(Math.min(1100, screen.availWidth * 0.58));
  window.open(url, '_blank', `noopener,noreferrer,popup,width=${w},height=${screen.availHeight - 60},left=${screen.availWidth - w},top=0`);
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const keyOf = (a: Arrival) => `${a.name}|${a.time}|${a.size}`;

/** Watches Downloads from the moment the browser was opened, so "Download" on a site lands here. */
function useArrivals(say: (s: string, bad?: boolean) => void) {
  const { open, since, auto } = useModelBrowser();
  const [files, setFiles] = useState<Arrival[]>([]);
  const busy = useRef(false);
  useEffect(() => {
    if (!open || since) return;
    ask<{ now: number; folder: string }>({ action: 'now' }).then((j) => useModelBrowser.setState({ since: j.now, folder: j.folder }), (e) => say(message(e), true));
  }, [open, since, say]);
  useEffect(() => {
    if (!since) { setFiles([]); return; }
    let on = true;
    const look = async () => {
      if (busy.current) return;
      busy.current = true;
      try {
        const { files: f } = await ask<{ files: Arrival[] }>({ action: 'arrivals', since });
        if (!on) return;
        setFiles(f);
        // only while this window is open: files saved by the app later must not come back in
        if (auto && open) for (const a of [...f].reverse()) {
          if (useModelBrowser.getState().seen.includes(keyOf(a))) continue;
          useModelBrowser.setState((s) => ({ seen: [...s.seen, keyOf(a)] }));
          try { say(`From ${useModelBrowser.getState().folder}: ${await bring({ action: 'pick', name: a.name, since })}`); } catch (e) { say(message(e), true); }
        }
      } catch { /* the next look may work */ } finally { busy.current = false; }
    };
    if (!open) return;
    void look();
    const t = setInterval(() => void look(), 2000);
    return () => { on = false; clearInterval(t); };
  }, [open, since, auto, say]);
  return files;
}

export function ModelBrowser() {
  const { open, since, folder, auto, q } = useModelBrowser();
  const [tab, setTab] = useState<'free' | 'sites' | 'link'>('free');
  const [source, setSource] = useState('freecad');
  const [repo, setRepo] = useState('');
  const [items, setItems] = useState<Item[]>([]);
  const [total, setTotal] = useState(-1);
  const [page, setPage] = useState(0);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState<{ t: string; bad?: boolean } | null>(null);
  const [link, setLink] = useState('');
  const asked = useRef(0);
  const searched = useRef('');
  const say = useCallback((t: string, bad?: boolean) => setMsg({ t, bad }), []);
  const files = useArrivals(say);

  const search = async (p = 0, src = source) => {
    const mine = ++asked.current;
    if (!p) searched.current = q;
    setBusy('search');
    setMsg(null);
    try {
      const j = await ask<{ items: Item[]; total: number; note: string }>({ action: 'search', source: src === 'github' ? `github:${repo}` : src, q: searched.current, page: p });
      if (mine !== asked.current) return;
      setItems((old) => (p ? [...old, ...j.items] : j.items));
      setTotal(j.total);
      setPage(p);
      if (j.note) setMsg({ t: j.note });
    } catch (e) {
      if (mine === asked.current) { setMsg({ t: message(e), bad: true }); if (!p) { setItems([]); setTotal(-1); } }
    } finally {
      if (mine === asked.current) setBusy('');
    }
  };
  const add = async (key: string, body: object) => {
    setBusy(key);
    setMsg({ t: 'Getting the file…' });
    try { setMsg({ t: await bring(body) }); } catch (e) { setMsg({ t: message(e), bad: true }); }
    setBusy('');
  };
  const choose = (s: string) => {
    setSource(s);
    setItems([]);
    setTotal(-1);
    setMsg(null);
    asked.current++;
    setBusy('');
    if (s !== 'github' && q.trim()) void search(0, s);
  };
  const lib = LIBRARIES.find((l) => l[0] === source)!;

  return (
    <Dialog.Root open={open} onOpenChange={(o) => useModelBrowser.setState(o ? { open: true } : { open: false, since: 0 })}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/55" />
        <Dialog.Content aria-describedby={undefined} data-testid="model-browser" className="fixed left-1/2 top-1/2 z-50 flex h-[min(760px,calc(100vh-32px))] w-[min(980px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex-col gap-2.5 rounded-xl border border-line-strong bg-surface p-4 text-[13px] shadow-2xl outline-none">
          <div className="flex items-center gap-2">
            <Dialog.Title className="m-0 flex-1 text-[16px] font-extrabold">Find models</Dialog.Title>
            <Dialog.Close className={btn} aria-label="Close"><CloseIcon /></Dialog.Close>
          </div>
          <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); if (tab === 'free') void search(0); }}>
            <input autoFocus className={`${inp} min-w-40 flex-1`} value={q} onChange={(e) => useModelBrowser.setState({ q: e.target.value })} placeholder="What are you looking for? For example: bracket" aria-label="Search models" data-testid="mb-q" />
            {tab === 'free' && source === 'github' && <input className={`${inp} w-56`} value={repo} onChange={(e) => setRepo(e.target.value.trim().replace('https://github.com/', '').split('/').slice(0, 2).join('/'))} placeholder="owner/name" aria-label="GitHub project" data-testid="mb-repo" />}
            {tab === 'free' && <button className={primary} disabled={busy === 'search'} data-testid="mb-search">{busy === 'search' ? 'Searching…' : 'Search'}</button>}
          </form>
          <div className="flex flex-wrap gap-1.5" role="tablist">
            {([['free', 'Free libraries (no sign-in)'], ['sites', 'MakerWorld, Printables, Thangs…'], ['link', 'Paste a link']] as const).map(([id, l]) => (
              <button key={id} role="tab" aria-selected={tab === id} data-testid={`mb-tab-${id}`} className={`${btn} ${tab === id ? '!border-accent !bg-accent !text-white' : ''}`} onClick={() => { setTab(id); setMsg(null); }}>{l}</button>
            ))}
          </div>
          {msg && <div role={msg.bad ? 'alert' : 'status'} data-testid="mb-msg" className={`rounded-[8px] border border-line px-3 py-1.5 font-semibold ${msg.bad ? 'text-[#e5484d]' : ''}`}>{msg.t}</div>}

          <div className="min-h-0 flex-1 overflow-y-auto">
            {tab === 'free' && (
              <>
                <div className="flex flex-wrap gap-1.5">
                  {LIBRARIES.map(([id, l]) => <button key={id} data-testid={`mb-src-${id}`} aria-pressed={source === id} className={`${btn} ${source === id ? '!border-accent text-ink' : 'text-muted'}`} onClick={() => choose(id)}>{l}</button>)}
                </div>
                <p className="my-1.5 text-muted">{lib[2]} Add puts the file straight into the Model tab.</p>
                {total >= 0 && <p className="my-1 font-semibold" data-testid="mb-total">{total === 0 ? 'Nothing found. Try one simpler English word.' : `${total} found`}</p>}
                <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                  {items.map((it) => (
                    <div key={it.url} className="flex gap-2 rounded-[9px] border border-line p-2" data-testid="mb-item">
                      {it.image ? <img src={it.image} alt="" loading="lazy" referrerPolicy="no-referrer" className="h-16 w-16 shrink-0 rounded-md bg-surface-3 object-contain" /> : <span className="grid h-16 w-16 shrink-0 place-items-center rounded-md bg-surface-3 text-muted"><Ico name="cube" size={26} /></span>}
                      <div className="min-w-0 flex-1">
                        <b className="line-clamp-2 break-words">{it.title}</b>
                        <div className="truncate text-[11.5px] text-muted" title={it.by}>{it.by}</div>
                        <div className="text-[11.5px] text-muted">{it.file}, {formatBytes(it.size)}. Licence: {it.licence}</div>
                        <div className="mt-1 flex gap-1.5">
                          <button className={primary} disabled={!!busy} data-testid="mb-add" onClick={() => void add(it.url, { action: 'get', url: it.url })}>{busy === it.url ? 'Adding…' : 'Add'}</button>
                          <button className={btn} onClick={() => openSite(it.page)}>Page</button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
                {items.length > 0 && items.length < total && <button className={`${btn} mt-2`} data-testid="mb-more" disabled={!!busy} onClick={() => void search(page + 1)}>{busy === 'search' ? 'Loading…' : 'Show more'}</button>}
              </>
            )}

            {tab === 'sites' && (
              <div className="flex flex-col gap-2">
                <p className="m-0">Press a site. It opens beside the app, already searching for your words. Keep this window open, press <b>Download</b> on the site, and the model appears here by itself.</p>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {SITES.map((s) => (
                    <button key={s.name} className={`${btn} !p-3 text-left`} data-site={s.name} onClick={() => openSite(s.url(encodeURIComponent(q.trim())))}>
                      <b className="block text-[14px]">{s.name}</b>
                      <span className="text-[11.5px] font-normal text-muted">{q.trim() ? `Search “${q.trim()}”` : 'Open'}</span>
                    </button>
                  ))}
                </div>
                <p className="m-0 text-muted">Mesh Studio never asks for an account. If a site asks for its own account to download, that is the site’s rule and the app cannot remove it. Check the licence on the model’s page before selling prints.</p>
              </div>
            )}

            {tab === 'link' && (
              <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); if (link.trim()) void add('link', { action: 'get', url: link.trim() }); }}>
                <p className="m-0">Paste the address of a model file (STL, 3MF, STEP, OBJ, ZIP…). On many sites: right-click the download button and copy the link.</p>
                <div className="flex gap-2"><input className={`${inp} flex-1`} value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://…" aria-label="Link to a model file" data-testid="mb-link" /><button className={primary} disabled={!!busy || !link.trim()} data-testid="mb-link-add">{busy === 'link' ? 'Adding…' : 'Add'}</button></div>
              </form>
            )}
          </div>

          <div className="flex flex-col gap-1 rounded-[9px] border border-line p-2" data-testid="mb-arrivals">
            <label className="flex items-center gap-2"><input type="checkbox" checked={auto} data-testid="mb-auto" onChange={(e) => useModelBrowser.setState((s) => ({ auto: e.target.checked, seen: e.target.checked ? [...s.seen, ...files.map(keyOf)] : s.seen }))} /><b>Add new models from {folder} by themselves</b><span className="text-muted">{since ? 'while this window is open' : ''}</span></label>
            {files.slice(0, 4).map((f) => (
              <div key={keyOf(f)} className="flex items-center gap-2"><span className="min-w-0 flex-1 truncate">{f.name} <span className="text-muted">{formatBytes(f.size)}</span></span><button className={btn} disabled={!!busy} onClick={() => { useModelBrowser.setState((s) => ({ seen: [...s.seen, keyOf(f)] })); void add(keyOf(f), { action: 'pick', name: f.name, since }); }}>Add</button></div>
            ))}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
