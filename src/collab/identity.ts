// Who this browser is in collaboration, comments and approvals (kept in this browser).
import { create } from 'zustand';

const KEY = 'mesh-studio:identity';
const COLORS = ['#e8833a', '#3fb6a8', '#d65db1', '#5b8def', '#c9b037', '#7bc96f', '#e05d5d', '#a07cf0'];

export interface Identity { id: string; name: string; color: string }

function load(): Identity {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Identity | null;
    if (v?.id && v.name) return v;
  } catch {
    /* ignore */
  }
  const id = `u${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const n = parseInt(id.slice(-3), 36);
  return { id, name: `User ${(n % 900) + 100}`, color: COLORS[n % COLORS.length]! };
}

export const useIdentity = create<Identity & { set: (p: Partial<Identity>) => void }>()((set) => ({
  ...load(),
  set: (p) => set(p),
}));
useIdentity.subscribe((s) => {
  try {
    localStorage.setItem(KEY, JSON.stringify({ id: s.id, name: s.name, color: s.color }));
  } catch {
    /* ignore */
  }
});
export const me = () => useIdentity.getState();
export const PEER_COLORS = COLORS;
