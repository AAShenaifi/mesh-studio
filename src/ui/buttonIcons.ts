import { Children, isValidElement, type ReactNode } from 'react';

// Picks an icon for a text button from the verb it starts with, so every panel in every tab gets the
// same picture for the same action (Export, Delete, Apply, Paint…) without each panel choosing one.
// A Button can still pass its own `icon`, or `icon={false}` for none.

const RULES: Array<[RegExp, string]> = [
  [/^(cancel|close|✕|×|◀|next|previous|none\b|all\b|host\b)/i, ''],
  [/^start cut/i, 'scissors'],
  [/^start measur/i, 'ruler'],
  [/^start mat/i, 'assembly'],
  [/^try/i, 'sparkle'],
  [/^(ok|done|apply|use these|use for|use my|submit|accept|confirm|finish)/i, 'check'],
  [/^(reset|revert|restore defaults)/i, 'undo'],
  [/^undo/i, 'undo'],
  [/^redo/i, 'redo'],
  [/^(clear|remove|delete|erase|discard)/i, 'delete'],
  [/^send to model/i, 'tomodel'],
  [/^send .*cam|^send to cam/i, 'cam'],
  [/^(slice|print)/i, 'print'],
  [/^send/i, 'share'],
  [/^(export|download|g-code \(|svg$|dxf$|pdf$|save image)/i, 'export'],
  [/^save/i, 'save'],
  [/^(import|insert|restore from)/i, 'import'],
  [/^(open|load|choose|pick a file|browse)/i, 'folder'],
  [/^(copy|duplicate)/i, 'copy'],
  [/^paste/i, 'paste'],
  [/^(\+ ?)?(add|new)\b/i, 'plus'],
  [/^(create|make a lithophane)/i, 'sparkle'],
  [/^(arrange)/i, 'arrange'],
  [/^distribute x/i, 'distx'],
  [/^distribute/i, 'disty'],
  [/^(place|move selected|move by)/i, 'points'],
  [/^(paint|colour|color)/i, 'brush'],
  [/^fill the bed/i, 'duplicate'],
  [/^fill/i, 'bucket'],
  [/^stack/i, 'layers'],
  [/^(split|explode)/i, 'split'],
  [/^(merge|union|combine)/i, 'boolean'],
  [/^(cut|trim)/i, 'scissors'],
  [/^(simplify|decimate|remesh)/i, 'mesh'],
  [/^(smooth|subdivide|refine)/i, 'subdiv'],
  [/^extrude/i, 'extrude'],
  [/^(round|bevel|fillet|chamfer)/i, 'fillet'],
  [/^symmetri/i, 'symmetric'],
  [/^mirror/i, 'mirror'],
  [/^(rotate|[+−-]\s?90|tilt)/i, 'rotate'],
  [/^(scale|resize|inches|cm →|m →|mm →|fit to)/i, 'resize'],
  [/^(drop|lay flat|largest flat|auto orient|orient)/i, 'layflat'],
  [/^(centre|center)/i, 'target'],
  [/^(pick|click|select)/i, 'select'],
  [/^measure/i, 'ruler'],
  [/^(simulate|play|preview|run)/i, 'play'],
  [/^render/i, 'render'],
  [/^(find|search)/i, 'search'],
  [/^(rename|edit|replace|revise)/i, 'edit'],
  [/^(analy|check|validate|compare)/i, 'analyze'],
  [/^(repair|fix|rebuild)/i, 'repair'],
  [/^hollow/i, 'shell'],
  [/^drill/i, 'hole'],
  [/^(add text|text)/i, 'text'],
  [/^(assemble)/i, 'assembly'],
  [/^(generate|auto-dimension)/i, 'sparkle'],
  [/^(section)/i, 'section'],
  [/^(branch|share|invite|start a session|follow)/i, 'share'],
  [/^(post|reply|comment)/i, 'note'],
  [/^(round position)/i, 'snap'],
  [/^(lock|unlink)/i, 'link'],
  [/^(feed|spindle)/i, 'speed'],
];

/** Visible text of a React children tree (strings and numbers only). */
export function textOf(node: ReactNode): string {
  let out = '';
  Children.forEach(node, (c) => {
    if (typeof c === 'string' || typeof c === 'number') out += c;
    else if (isValidElement<{ children?: ReactNode }>(c)) out += textOf(c.props.children);
  });
  return out;
}

/** True when the children already draw an icon (an Ico, an svg or an image). */
export function hasGlyph(node: ReactNode): boolean {
  let found = false;
  Children.forEach(node, (c) => {
    if (found || !isValidElement<{ children?: ReactNode }>(c)) return;
    const t = c.type as unknown as { isIcon?: boolean } | string;
    if (t === 'svg' || t === 'img' || (typeof t !== 'string' && t?.isIcon)) found = true;
    else found = hasGlyph(c.props.children);
  });
  return found;
}

export function iconForLabel(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.length < 2) return '';
  for (const [re, icon] of RULES) if (re.test(t)) return icon;
  return '';
}
