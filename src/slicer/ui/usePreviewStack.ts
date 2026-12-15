import { useMemo } from 'react';
import { makeStack } from '../job';
import { configFromStore } from '../slice';
import { useSlicerStore } from '../store';

/** Settings stack for showing values in the panels (rebuilt whenever the configuration changes). */
export function usePreviewStack() {
  const s = useSlicerStore();
  return useMemo(() => {
    const cfg = configFromStore();
    const n = Math.max(1, Math.min(cfg.slots.length, Math.max(0, ...Object.values(cfg.colorMap)) + 1));
    return makeStack(cfg, n);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.printerId, s.nozzle, s.presetId, s.slots, s.user, s.userExt, s.colorMap, s.coolPlate, s.customMaterials, s.customPrinters, s.changer]);
}
