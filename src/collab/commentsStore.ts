// Comments and markup: threads pinned to 3D points / faces in the Model, CAD and Studio views,
// with replies, resolve and (in review mode) the camera viewpoint they were written from.
import { create } from 'zustand';

export type CommentWs = 'model' | 'cad' | 'studio';
export type V3 = [number, number, number];

export interface CommentView { ws: CommentWs; pos: V3; target: V3 }
export interface CommentAnchor {
  point: V3;
  normal?: V3;
  /** What was clicked: Model / Studio object id, CAD body + face id. */
  objectId?: string;
  body?: number;
  face?: number;
  label: string;
}
export interface Comment {
  id: string;
  /** Thread root id for replies (null for a root). */
  parent: string | null;
  ws: CommentWs;
  anchor: CommentAnchor | null;
  view: CommentView | null;
  author: string;
  authorId: string;
  color: string;
  text: string;
  createdAt: number;
  resolved: boolean;
  /** Last change (time, author id) for last-writer-wins between collaborators. */
  updatedAt: number;
  deleted?: boolean;
}

const KEY = 'mesh-studio:comments';
function load(): Comment[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]') as Comment[];
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

interface CommentState {
  comments: Comment[];
  /** Next click in a 3D view drops a pin. */
  placing: boolean;
  /** Pin dropped, waiting for the text. */
  draft: { ws: CommentWs; anchor: CommentAnchor | null; view: CommentView | null } | null;
  /** Review mode: every comment keeps the viewpoint; clicking one flies there. */
  review: boolean;
  showResolved: boolean;
  focused: string | null;
  set: (p: Partial<Omit<CommentState, 'set'>>) => void;
}

export const useComments = create<CommentState>()((set) => ({
  comments: load(),
  placing: false,
  draft: null,
  review: false,
  showResolved: false,
  focused: null,
  set: (p) => set(p),
}));

useComments.subscribe((s, p) => {
  if (s.comments === p.comments) return;
  try {
    localStorage.setItem(KEY, JSON.stringify(s.comments));
  } catch {
    /* storage full */
  }
});

/** Merges comments from a collaborator (newer update wins). Returns the ones that changed here. */
export function mergeComments(incoming: Comment[]): Comment[] {
  const cur = useComments.getState().comments;
  const byId = new Map(cur.map((c) => [c.id, c]));
  const changed: Comment[] = [];
  for (const c of incoming) {
    const have = byId.get(c.id);
    if (!have || c.updatedAt > have.updatedAt || (c.updatedAt === have.updatedAt && c.authorId > have.authorId && JSON.stringify(c) !== JSON.stringify(have))) {
      byId.set(c.id, c);
      changed.push(c);
    }
  }
  if (changed.length) useComments.setState({ comments: [...byId.values()].sort((a, b) => a.createdAt - b.createdAt) });
  return changed;
}

export const threadsOf = (list: Comment[], ws?: CommentWs) => list.filter((c) => !c.parent && !c.deleted && (!ws || c.ws === ws));
export const repliesOf = (list: Comment[], id: string) => list.filter((c) => c.parent === id && !c.deleted);
