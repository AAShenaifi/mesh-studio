import type { CadDoc, Variable } from './types';
import type { CadConfig } from './featuresExtra';

/** The active configuration row (if any). */
export const activeConfig = (doc: CadDoc): CadConfig | undefined => (doc.activeConfig ? doc.configs?.find((c) => c.name === doc.activeConfig) : undefined);

/** Variables with the active configuration's values applied. */
export function configVariables(doc: CadDoc, cfg: CadConfig | undefined = activeConfig(doc)): Variable[] {
  if (!cfg) return doc.variables;
  return doc.variables.map((v) => {
    const o = cfg.values[v.name];
    return o !== undefined && String(o).trim() !== '' ? { ...v, expr: o } : v;
  });
}

/** The document as the active configuration builds it (variables + suppressed features). */
export function configDoc(doc: CadDoc, name: string | undefined = doc.activeConfig): CadDoc {
  const cfg = name ? doc.configs?.find((c) => c.name === name) : undefined;
  if (!cfg) return doc;
  const sup = new Set(cfg.suppress ?? []);
  return {
    ...doc,
    variables: configVariables(doc, cfg),
    features: sup.size ? doc.features.map((f) => (sup.has(f.id) ? { ...f, suppressed: true } : f)) : doc.features,
  };
}
