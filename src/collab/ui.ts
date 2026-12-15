import { IS_WEB } from '../platform';
import { create } from 'zustand';

export type CloudTab = 'live' | 'versions' | 'release' | 'comments' | 'backup';

/** The Cloud drawer (collaboration, versions, release, comments, backup). */
export const useCloudUi = create<{ open: boolean; tab: CloudTab; joinCode: string; set: (p: Partial<{ open: boolean; tab: CloudTab; joinCode: string }>) => void }>()((set) => ({
  open: false,
  tab: IS_WEB ? 'versions' : 'live',
  joinCode: '',
  set: (p) => set(p),
}));

export const openCloud = (tab?: CloudTab) => useCloudUi.setState((s) => ({ open: true, tab: tab ?? s.tab }));
