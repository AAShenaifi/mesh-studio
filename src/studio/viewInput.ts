// Extra viewport input handlers (grease pencil drawing, Poly Build, IK target dragging, bone grab).
// A handler that accepts pointer-down receives the following moves and the pointer-up.
export interface ViewInputHandler {
  id: string;
  /** Return true to take the press (canvas pixels). */
  down: (x: number, y: number, e: PointerEvent) => boolean;
  move?: (x: number, y: number, e: PointerEvent) => void;
  up?: (x: number, y: number, e: PointerEvent) => void;
  /** Pointer moves without a press (hover); return true to consume. */
  hover?: (x: number, y: number, e: PointerEvent) => boolean;
}

const handlers: ViewInputHandler[] = [];
let active: ViewInputHandler | null = null;
/** Set while a modal handler (e.g. bone grab) follows the mouse without a press. */
let modal: ViewInputHandler | null = null;

export function registerViewInput(h: ViewInputHandler) {
  const i = handlers.findIndex((x) => x.id === h.id);
  if (i >= 0) handlers[i] = h;
  else handlers.push(h);
}

export function setModalInput(h: ViewInputHandler | null) {
  modal = h;
}
export const modalInputActive = () => !!modal;

export function routeDown(x: number, y: number, e: PointerEvent): boolean {
  if (modal) {
    const h = modal;
    if (h.down(x, y, e)) { active = null; return true; }
  }
  for (const h of handlers) if (h.down(x, y, e)) { active = h; return true; }
  return false;
}
export function routeMove(x: number, y: number, e: PointerEvent): boolean {
  if (active) { active.move?.(x, y, e); return true; }
  if (modal) { modal.hover?.(x, y, e); return true; }
  for (const h of handlers) if (h.hover?.(x, y, e)) return true;
  return false;
}
export function routeUp(x: number, y: number, e: PointerEvent): boolean {
  if (!active) return false;
  const h = active;
  active = null;
  h.up?.(x, y, e);
  return true;
}
