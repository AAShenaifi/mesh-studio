export function suggestOrientations(
  topo: any,
  opts?: { top?: number; threshold?: number },
): Array<{
  rot: number[];
  label?: string;
  score?: number;
  overArea?: number;
  bedArea?: number;
  finCount?: number;
  tines?: number;
}>;
