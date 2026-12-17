import { useEffect, useRef } from 'react';
import { useThree } from '@react-three/fiber';
import { useAppStore } from '../store/useAppStore';
import { useSettingsStore } from '../store/useSettingsStore';
import { isSoftwareRenderer, printedLookUniforms } from './printedLook';

/**
 * Feeds the Printed look switch and layer height into the shared shader uniforms. On a software
 * renderer (graphics acceleration off) the per-pixel layer lines are left out and the objects only
 * get the matte plastic finish, with a one-time note saying why.
 */
export function PrintedLookSync() {
  const gl = useThree((s) => s.gl);
  const invalidate = useThree((s) => s.invalidate);
  const on = useAppStore((s) => s.printedLook);
  const layer = useSettingsStore((s) => s.printLayerHeight);
  const noted = useRef(false);
  useEffect(() => {
    const software = isSoftwareRenderer(gl);
    printedLookUniforms.uPrintOn.value = on ? 1 : 0;
    printedLookUniforms.uPrintLines.value = software ? 0 : 1;
    printedLookUniforms.uLayerH.value = layer;
    invalidate();
    if (on && software && !noted.current) {
      noted.current = true;
      useAppStore.getState().setNotice('Printed look: layer lines need graphics acceleration, so only the matte plastic finish is shown. Turn on "Use graphics acceleration when available" in your browser settings and reload to see them.');
    }
  }, [gl, on, layer, invalidate]);
  return null;
}
