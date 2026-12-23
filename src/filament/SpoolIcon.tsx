// A filament spool drawn from its data: the winding has the filament's colour and gets thinner as it is
// used up, and the sticker on the clear flange names the material.
import { useId, type CSSProperties } from 'react';

const CX = 53, CY = 60, SX = 0.9; // centre of the front flange; the spool is turned a little to the left
const DEPTH = 18;
const CORE = 19, FULL = 47, FLANGE = 52;

const luminance = (hex: string) => {
  const n = parseInt(hex.replace('#', '').padEnd(6, '0').slice(0, 6), 16) || 0;
  return (((n >> 16) & 255) * 0.299 + ((n >> 8) & 255) * 0.587 + (n & 255) * 0.114) / 255;
};

/** Outline of a lying cylinder of radius r between the two flanges. */
const drum = (r: number) => `M${CX} ${CY - r}H${CX + DEPTH}A${r * SX} ${r} 0 0 1 ${CX + DEPTH} ${CY + r}H${CX}A${r * SX} ${r} 0 0 1 ${CX} ${CY - r}Z`;

/** Short enough for the sticker: "PETG HF (high flow)" becomes "PETG HF". */
export const stickerText = (material: string) => material.replace(/\s*\(.*\)/, '').replace(/^(Generic|Bambu)\s+/i, '');

export function SpoolIcon({ color, left, label, size = 120, className }: { color: string; /** 0 to 1 */ left: number; label?: string; size?: number; className?: string }) {
  const id = useId();
  const p = Math.max(0, Math.min(1, left));
  // the winding's area, not its radius, goes with the weight
  const r = Math.sqrt(CORE ** 2 + p * (FULL ** 2 - CORE ** 2));
  const dark = luminance(color) < 0.35;
  const thread = dark ? '#fff' : '#000';
  const detailed = size >= 48;
  const rings = detailed ? Array.from({ length: Math.floor((FULL - CORE) / 3.4) }, (_, i) => CORE + 3.4 * (i + 1)) : [];
  // set as CSS too, so the winding visibly shrinks when a print takes filament off it
  const shape = (d: string) => ({ d, style: { d: `path("${d}")`, transition: 'd 300ms ease-out' } as CSSProperties });
  const text = label ? stickerText(label) : '';
  const font = Math.min(13, 82 / Math.max(1, text.length));
  return (
    <svg viewBox="0 0 120 120" width={size} height={size} className={className} aria-hidden="true" data-testid="spool-icon">
      <defs>
        <linearGradient id={`${id}s`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity={0.28} />
          <stop offset="0.3" stopColor="#fff" stopOpacity={0.04} />
          <stop offset="1" stopColor="#000" stopOpacity={0.42} />
        </linearGradient>
        <linearGradient id={`${id}f`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity={0.26} />
          <stop offset="0.45" stopColor="#fff" stopOpacity={0.05} />
          <stop offset="1" stopColor="#fff" stopOpacity={0.12} />
        </linearGradient>
      </defs>
      {/* back flange */}
      <ellipse cx={CX + DEPTH} cy={CY} rx={FLANGE * SX} ry={FLANGE} fill="#3b3048" stroke="#8f7fa0" strokeWidth={1.6} />
      {/* empty core, then the filament wound on it */}
      <path d={drum(CORE)} fill="#8f7fa0" />
      {p > 0.004 && (
        <g>
          <path {...shape(drum(r))} fill={color} />
          <path {...shape(drum(r))} fill={`url(#${id}s)`} />
          {detailed && [4, 8, 12, 16].map((x) => (
            <path key={x} {...shape(`M${CX + x} ${CY - r}A${r * SX} ${r} 0 0 1 ${CX + x} ${CY + r}`)} fill="none" stroke={thread} strokeOpacity={0.2} strokeWidth={0.9} />
          ))}
          <ellipse cx={CX} cy={CY} rx={r * SX} ry={r} style={{ rx: r * SX, ry: r, transition: 'rx 300ms ease-out, ry 300ms ease-out' }} fill={color} stroke={thread} strokeOpacity={0.3} strokeWidth={1} />
          {rings.map((k) => <ellipse key={k} cx={CX} cy={CY} rx={k * SX} ry={k} fill="none" stroke={thread} strokeOpacity={k < r - 0.5 ? 0.15 : 0} strokeWidth={0.9} style={{ transition: 'stroke-opacity 300ms ease-out' }} />)}
        </g>
      )}
      {/* clear front flange with its hub */}
      <ellipse cx={CX} cy={CY} rx={FLANGE * SX} ry={FLANGE} fill={`url(#${id}f)`} stroke="#d9cfe0" strokeWidth={detailed ? 2 : 4} />
      {detailed && <path d={`M${CX - 39} ${CY - 18}A${44 * SX} 44 0 0 1 ${CX - 8} ${CY - 43}`} fill="none" stroke="#fff" strokeOpacity={0.5} strokeWidth={2.4} strokeLinecap="round" />}
      <ellipse cx={CX} cy={CY} rx={CORE * SX} ry={CORE} fill="#cdc1d6" />
      <ellipse cx={CX} cy={CY} rx={11 * SX} ry={11} fill="#16101d" />
      <path d={`M${CX - 2} ${CY - 10.8}A${11 * SX} 11 0 0 1 ${CX - 2} ${CY + 10.8}A${9 * SX} 11 0 0 0 ${CX - 2} ${CY - 10.8}Z`} fill="#8f7fa0" />
      {detailed && text && (
        <g>
          <rect x={CX - 31} y={CY + 22} width={62} height={18} rx={2.5} fill="#f6f1f8" stroke="#000" strokeOpacity={0.25} strokeWidth={0.8} />
          {/* the colour stays readable when the spool is empty */}
          <rect x={CX - 31} y={CY + 22} width={8} height={18} rx={2.5} fill={color} stroke="#000" strokeOpacity={0.35} strokeWidth={0.8} />
          <text x={CX + 4} y={CY + 31.4} textAnchor="middle" dominantBaseline="central" fontSize={font} fontWeight={800} fill="#1b1322">{text}</text>
        </g>
      )}
    </svg>
  );
}
