import type { ComponentType } from 'react';

/** HTML panels floating over the Model viewport (generator parameters, …). */
export const viewportPanels: ComponentType[] = [];
export function registerViewportPanel(c: ComponentType) {
  viewportPanels.push(c);
}
