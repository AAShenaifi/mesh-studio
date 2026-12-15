export type BaseKind = 'none' | 'plate' | 'pill' | 'contour';
export type RingKind = 'none' | 'left' | 'right' | 'top';

/** Edits to single letters (slot index = position in the laid-out text, spaces included). */
export interface LetterEdit {
  /** Extrusion above the base (mm). */
  height?: number;
  /** Colour (#rrggbb). */
  color?: string;
  /** Size multiplier (1 = normal). */
  scale?: number;
  /** Vertical shift (mm). */
  dy?: number;
}

export interface NameSettings {
  text: string;
  fontId: string;
  /** Capital-letter height (mm). */
  size: number;
  /** Extra space between letters (mm, may be negative). */
  spacing: number;
  lineSpacing: number;
  /** Stand the sign upright like a desk sign: text faces front, extrusion is the depth, the bottom is flat. */
  stand: boolean;
  /** Standing only: height (mm) of a flat foot bar along the bottom that joins the letters and makes it sit on the desk; 0 = none. */
  foot: number;
  /** Thickens every letter outline by this much (mm); 0 = as the font draws it. Joins touching script letters. */
  grow: number;
  align: 'left' | 'center' | 'right';
  height: number;
  color: string;
  base: BaseKind;
  baseColor: string;
  thickness: number;
  padding: number;
  radius: number;
  join: boolean;
  ring: RingKind;
  holeDiameter: number;
  wall: number;
  edits: Record<number, LetterEdit>;
}

export const DEFAULTS: NameSettings = {
  text: 'Abdullah',
  fontId: 'montserrat-extrabold',
  size: 18,
  spacing: 0,
  lineSpacing: 1.35,
  stand: false,
  foot: 3,
  grow: 0,
  align: 'center',
  height: 4,
  color: '#f1e9f5',
  base: 'plate',
  baseColor: '#2a2a2e',
  thickness: 2,
  padding: 4,
  radius: 4,
  join: true,
  ring: 'none',
  holeDiameter: 4.5,
  wall: 2,
  edits: {},
};

/** One-click looks. Each only sets the fields it lists; the text and the per-letter edits are kept. */
export interface NamePreset { id: string; label: string; hint: string; set: Partial<NameSettings> }
export const PRESETS: NamePreset[] = [
  { id: 'script', label: 'Script sign', hint: 'Thick joined script letters standing upright on a flat foot, like a name sign for a desk or shelf', set: { stand: true, foot: 3, fontId: 'lobster-regular', size: 40, spacing: -2.2, grow: 0.9, height: 10, base: 'none', color: '#f4f1ea', align: 'center', lineSpacing: 1.1 } },
  { id: 'script-base', label: 'Script on base', hint: 'The same script on a thin outline base so it prints as one piece', set: { stand: true, foot: 3, fontId: 'lobster-regular', size: 34, spacing: -1.8, grow: 0.8, height: 6, base: 'contour', join: true, thickness: 2, padding: 2.5, color: '#f4f1ea', baseColor: '#2a2a2e', align: 'center', lineSpacing: 1.1 } },
  { id: 'block', label: 'Block plate', hint: 'Bold capitals on a rounded plate', set: { stand: false, fontId: 'montserrat-extrabold', size: 18, spacing: 0, grow: 0, height: 4, base: 'plate', thickness: 2, padding: 4, radius: 4, color: '#f1e9f5', baseColor: '#2a2a2e', ring: 'none' } },
  { id: 'keyring', label: 'Key-ring tag', hint: 'Pill base with a hole for a key ring', set: { stand: false, fontId: 'fredoka-bold', size: 14, spacing: 0.4, grow: 0, height: 3, base: 'pill', thickness: 2.4, padding: 3.5, color: '#f1e9f5', baseColor: '#2a2a2e', ring: 'left', holeDiameter: 4.5, wall: 2 } },
];
