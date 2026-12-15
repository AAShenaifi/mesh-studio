import { useMemo, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useAppStore } from '../store/useAppStore';
import { useSettingsStore } from '../store/useSettingsStore';
import { TOOL_PREFS_KEY, useToolPrefs } from '../store/useToolPrefs';
import { safeStorage } from '../settings/safeStorage';
import { useCloudUi } from '../collab/ui';
import { CloseIcon } from './icons';
import { Button, SwitchInput } from './primitives';
import { panelIcon, panels } from './panels';
import { Ico } from './Ico';

const TAB_LABEL: Record<string, string> = { scene: 'Scene', edit: 'Edit', paint: 'Paint', create: 'Create' };
const TAB_ICON: Record<string, string> = { scene: 'scene', edit: 'edit', paint: 'palette', create: 'create' };
const TAB_ORDER = ['scene', 'edit', 'paint', 'create'];

/** Preferences only — never projects, versions, comments, printers, spools or slicer profiles. */
export const PREFERENCE_KEYS = [
  'mesh-studio:settings',
  TOOL_PREFS_KEY,
  'mesh-studio:arrange',
  'mesh-studio:litho-settings',
  'mesh-studio:print-estimate',
  'mesh-studio:setting-favorites',
  'mesh-studio:generator-favourites',
];

export function resetPreferences() {
  for (const k of PREFERENCE_KEYS) safeStorage.removeItem(k);
  useSettingsStore.getState().reset();
  useToolPrefs.getState().reset();
  // the stores above write their defaults back; drop them so a reload starts from the code defaults
  for (const k of PREFERENCE_KEYS) safeStorage.removeItem(k);
}

/** "Tools & reset": choose which Model-tab tools are shown, and reset preferences. */
export function ToolsDialog() {
  const open = useAppStore((s) => s.dialog === 'tools');
  const setDialog = useAppStore((s) => s.setDialog);
  const hidden = useToolPrefs((s) => s.hidden);
  const { setEnabled, setMany } = useToolPrefs.getState();
  const [q, setQ] = useState('');
  const [confirm, setConfirm] = useState(false);
  /** Groups the user opened; everything starts collapsed so the list is not a wall of switches. */
  const [openGroups, setOpenGroups] = useState<string[]>([]);
  const [done, setDone] = useState<string | null>(null);

  const groups = useMemo(() => {
    const out = new Map<string, string[]>();
    for (const p of panels) {
      const list = out.get(p.tab) ?? [];
      if (!list.includes(p.title)) list.push(p.title);
      out.set(p.tab, list);
    }
    return [...out.entries()].sort((a, b) => TAB_ORDER.indexOf(a[0]) - TAB_ORDER.indexOf(b[0]));
    // panels are registered at start-up; recompute when the dialog opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const total = groups.reduce((n, [, l]) => n + l.length, 0);
  const shown = groups.reduce((n, [, l]) => n + l.filter((t) => !hidden.includes(t)).length, 0);
  const match = (t: string) => !q.trim() || t.toLowerCase().includes(q.trim().toLowerCase());
  const flash = (m: string) => { setDone(m); window.setTimeout(() => setDone((d) => (d === m ? null : d)), 2500); };

  return (
    <Dialog.Root open={open} onOpenChange={(o) => { setDialog(o ? 'tools' : null); if (!o) { setConfirm(false); setQ(''); } }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/55 backdrop-blur-[2px]" />
        <Dialog.Content
          className="fixed left-1/2 top-1/2 z-50 flex max-h-[min(760px,calc(100vh-32px))] w-[min(520px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl border border-line-strong bg-surface shadow-2xl outline-none"
          data-testid="tools-dialog"
        >
          <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
            <Dialog.Title className="m-0 flex min-w-0 items-center gap-2 text-base font-extrabold"><Ico name="wrench" size={19} className="shrink-0 text-accent-hi" />Tools &amp; reset</Dialog.Title>
            <Dialog.Close asChild>
              <button type="button" aria-label="Close" className="rounded-md p-1 text-muted hover:bg-surface-3 hover:text-ink">
                <CloseIcon />
              </button>
            </Dialog.Close>
          </div>
          <Dialog.Description className="sr-only">Enable or disable Model tab tools, and reset preferences. Saved on this device.</Dialog.Description>

          <div className="overflow-y-auto px-5 py-4">
            <div className="mb-2 flex items-center justify-between gap-2">
              <h3 className="m-0 text-xs font-bold uppercase tracking-[0.8px] text-accent-soft">Enable tools</h3>
              <span className="text-[11.5px] text-muted" data-testid="tools-count">{shown} of {total} enabled</span>
            </div>
            <p className="m-0 mb-2 text-[12px] text-muted">Turn on only the tools you need. A tool that is off stays out of the Model sidebar until you enable it here (Objects and Selection are always there). Nothing is deleted.</p>
            <input
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Find a tool…"
              aria-label="Find a tool"
              className="mb-2 w-full rounded-md border border-line bg-surface-2 px-2 py-1.5 text-[13px] text-ink outline-none focus:border-accent"
              data-testid="tools-search"
            />
            {groups.map(([tab, titles]) => {
              const vis = titles.filter(match);
              if (!vis.length) return null;
              const on = titles.filter((t) => !hidden.includes(t)).length;
              const isOpen = !!q.trim() || openGroups.includes(tab);
              return (
                <div key={tab} role="group" aria-label={`${TAB_LABEL[tab] ?? tab} tools`} className="mb-2 rounded-md border border-line" data-tools-group={tab}>
                  <div className="flex items-center justify-between px-2.5 py-1.5">
                    <button
                      type="button"
                      aria-expanded={isOpen}
                      data-testid={`tools-group-${tab}`}
                      onClick={() => setOpenGroups((g) => (g.includes(tab) ? g.filter((x) => x !== tab) : [...g, tab]))}
                      className="flex flex-1 items-center gap-1.5 text-left text-[13px] font-bold text-ink"
                    >
                      <Ico name="chevron" size={14} className={`shrink-0 text-faint transition-transform ${isOpen ? 'rotate-90' : ''}`} />
                      <Ico name={TAB_ICON[tab] ?? 'wrench'} size={15} className="shrink-0 text-accent-hi" />
                      {TAB_LABEL[tab] ?? tab}
                      <span className="text-[11.5px] font-normal text-muted">{on} of {titles.length} on</span>
                    </button>
                    <span className="flex gap-1">
                      <button type="button" className="rounded px-1.5 text-[11.5px] text-accent-soft hover:bg-surface-3" onClick={() => setMany(vis, true)}>Enable all</button>
                      <button type="button" className="rounded px-1.5 text-[11.5px] text-muted hover:bg-surface-3" onClick={() => setMany(vis, false)}>Disable all</button>
                    </span>
                  </div>
                  {isOpen && (
                    <ul className="m-0 list-none border-t border-line p-0">
                      {vis.map((t) => {
                        const id = `tool-${tab}-${t}`.replace(/[^a-z0-9-]/gi, '_');
                        return (
                          <li key={t} className="flex items-center justify-between border-b border-line px-2.5 py-1.5 last:border-b-0">
                            <label htmlFor={id} className="flex items-center gap-2 text-[13px] text-ink"><Ico name={panelIcon({ title: t })} size={16} className="text-muted" />{t}</label>
                            <SwitchInput id={id} label={`Enable ${t}`} checked={!hidden.includes(t)} onChange={(v) => setEnabled(t, v)} />
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              );
            })}

            <h3 className="m-0 mb-2 mt-4 border-t border-line pt-3 text-xs font-bold uppercase tracking-[0.8px] text-accent-soft">Reset</h3>
            <div className="flex flex-col gap-1.5">
              <Button data-testid="reset-tools" onClick={() => { useToolPrefs.getState().reset(); flash('All Model tools are enabled again.'); }}>Reset tools to defaults (enable all)</Button>
              <Button data-testid="reset-settings" onClick={() => { useSettingsStore.getState().reset(); flash('Settings are back to their defaults.'); }}>Reset settings to defaults</Button>
              {!confirm ? (
                <Button variant="ghost" data-testid="reset-prefs" onClick={() => setConfirm(true)}>Reset all preferences and reload…</Button>
              ) : (
                <div className="flex flex-col gap-1.5 rounded-md border border-warn p-2" role="alertdialog" aria-label="Reset all preferences?">
                  <p className="m-0 text-[12px] text-ink">
                    Clears settings, tool visibility, favourites and remembered tool options on this browser, then reloads for a fresh start.
                    <b> Your projects, versions, comments, printers, spools and slicer profiles are kept.</b>
                  </p>
                  <div className="flex gap-1">
                    <Button data-testid="reset-prefs-yes" onClick={() => { resetPreferences(); window.location.reload(); }}>Reset and reload</Button>
                    <Button variant="ghost" onClick={() => setConfirm(false)}>Cancel</Button>
                  </div>
                </div>
              )}
              <p className="m-0 text-[11.5px] text-muted">
                To delete projects and all data kept in this browser, use{' '}
                <button type="button" className="text-accent-soft underline" onClick={() => { setDialog(null); useCloudUi.setState({ open: true, tab: 'backup' }); }}>
                  Backup → Erase this browser's workspace
                </button>
                .
              </p>
              {done && <p role="status" className="m-0 text-[12px] text-ok" data-testid="reset-done">{done}</p>}
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
