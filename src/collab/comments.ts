// Comment actions (the store is commentsStore.ts; collaborators get changes through session.ts).
import { useAppStore } from '../store/useAppStore';
import { me } from './identity';
import { useComments, type Comment, type CommentAnchor, type CommentView, type CommentWs } from './commentsStore';
import { setView, viewOf } from './views';

const cid = () => `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

function put(c: Comment) {
  const list = useComments.getState().comments;
  const i = list.findIndex((x) => x.id === c.id);
  useComments.setState({ comments: i >= 0 ? list.map((x) => (x.id === c.id ? c : x)) : [...list, c] });
  return c;
}

/** New thread. With no view given, review mode records the current camera of that workspace. */
export function addComment(text: string, ws: CommentWs, anchor: CommentAnchor | null = null, view?: CommentView | null): Comment | null {
  const t = text.trim();
  if (!t) return null;
  const i = me();
  const now = Date.now();
  const v = view !== undefined ? view : useComments.getState().review ? viewOf(ws) : null;
  return put({ id: cid(), parent: null, ws, anchor, view: v, author: i.name, authorId: i.id, color: i.color, text: t, createdAt: now, resolved: false, updatedAt: now });
}

export function reply(threadId: string, text: string): Comment | null {
  const root = useComments.getState().comments.find((c) => c.id === threadId);
  const t = text.trim();
  if (!root || !t) return null;
  const i = me();
  const now = Date.now();
  return put({ id: cid(), parent: root.id, ws: root.ws, anchor: null, view: null, author: i.name, authorId: i.id, color: i.color, text: t, createdAt: now, resolved: false, updatedAt: now });
}

function patch(id: string, p: Partial<Comment>) {
  const c = useComments.getState().comments.find((x) => x.id === id);
  if (!c) return null;
  return put({ ...c, ...p, updatedAt: Math.max(Date.now(), c.updatedAt + 1) });
}
export const resolveThread = (id: string, resolved = true) => patch(id, { resolved });
export const deleteComment = (id: string) => patch(id, { deleted: true });

/** Opens the comment's workspace and (when it has one) its viewpoint. */
export function goToComment(id: string) {
  const c = useComments.getState().comments.find((x) => x.id === id);
  if (!c) return;
  useComments.setState({ focused: id });
  const app = useAppStore.getState();
  if (app.workspace !== c.ws) app.setWorkspace(c.ws);
  if (c.view) {
    const v = c.view;
    // the view may still be mounting after a tab switch
    let n = 0;
    const tryIt = () => {
      if (setView(v) || n++ > 40) return;
      setTimeout(tryIt, 50);
    };
    tryIt();
  }
}

/** Next / previous open thread (review mode walk-through). */
export function stepReview(dir: 1 | -1): string | null {
  const s = useComments.getState();
  const list = s.comments.filter((c) => !c.parent && !c.deleted && !c.resolved);
  if (!list.length) return null;
  const i = list.findIndex((c) => c.id === s.focused);
  const next = list[(i + dir + list.length) % list.length]!;
  goToComment(next.id);
  return next.id;
}
