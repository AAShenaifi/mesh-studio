// Mode transitions for shape keys and multires: entering Edit / Sculpt mode swaps the active shape key
// (or the multires sculpt level) into the mesh; leaving stores it back. Undo snapshots stay consistent
// because the swap travels with the document and the mode together.
import { useStudio } from './store';
import { beginKeyEdit, endKeyEdit } from './shapekeys';
import { beginMultiresSculpt, endMultiresSculpt } from './multires';
import type { StudioObject } from './types';

let busy = false;

function sync() {
  if (busy) return;
  const s = useStudio.getState();
  const editingMode = s.mode === 'edit' || s.mode === 'sculpt';
  let changed = false;
  const objects = s.doc.objects.map((o) => {
    const want = editingMode && o.id === s.active && (o.kind ?? 'mesh') === 'mesh';
    let out: StudioObject = o;
    // leave
    if (out.multires?.sculpting && !(want && s.mode === 'sculpt')) out = endMultiresSculpt(out);
    if (out.shapeKeys?.editing && !want) out = endKeyEdit(out);
    // enter
    if (want) {
      if (s.mode === 'sculpt' && !out.multires?.sculpting && !out.shapeKeys?.editing) out = beginMultiresSculpt(out);
      if (!out.multires?.sculpting && out.shapeKeys && !out.shapeKeys.editing) out = beginKeyEdit(out);
    }
    if (out !== o) changed = true;
    return out;
  });
  if (!changed) return;
  busy = true;
  try {
    useStudio.setState({ doc: { ...s.doc, objects } });
  } finally {
    busy = false;
  }
}

let installed = false;
export function installModeHooks() {
  if (installed) return;
  installed = true;
  useStudio.subscribe((st, prev) => {
    if (st.mode !== prev.mode || st.active !== prev.active) sync();
  });
}
installModeHooks();
