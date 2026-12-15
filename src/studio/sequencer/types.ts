// Video Sequence Editor data saved with the Studio scene (doc.sequencer).

export type StripType = 'scene' | 'image' | 'imageseq' | 'movie' | 'color' | 'text' | 'adjustment' | 'audio' | 'effect';
export type EffectKind = 'cross' | 'gammacross' | 'wipe' | 'add' | 'subtract' | 'multiply' | 'alphaover' | 'alphaunder';
export type BlendMode = 'replace' | 'alphaover' | 'alphaunder' | 'add' | 'subtract' | 'multiply' | 'screen' | 'darken' | 'lighten' | 'overlay' | 'difference';

/** Animated value on a strip (frame on the timeline, linear in between). */
export interface SeqKey { frame: number; value: number }

export interface SeqText {
  body: string;
  font: string;
  /** Pixels at the output resolution. */
  size: number;
  color: string;
  bold: boolean;
  /** Anchor position, 0…1 of the frame (from the left / bottom like Blender). */
  x: number;
  y: number;
  align: 'left' | 'center' | 'right';
  shadow: boolean;
  shadowColor: string;
  outline: boolean;
  outlineColor: string;
  /** Outline width (px at the output resolution). */
  outlineWidth: number;
  box: boolean;
  boxColor: string;
}

export interface SeqTransform {
  /** Offset in pixels at the output resolution (+y up). */
  x: number;
  y: number;
  scale: number;
  /** Degrees, counter-clockwise. */
  rotation: number;
  /** How media of another size fills the frame. */
  fit: 'fit' | 'fill' | 'stretch' | 'original';
  flipX: boolean;
  flipY: boolean;
}

export interface SeqColorBalance {
  on: boolean;
  /** Lift / gamma / gain as RGB multipliers (1 = neutral), like the Color Balance modifier. */
  lift: [number, number, number];
  gamma: [number, number, number];
  gain: [number, number, number];
  saturation: number;
}

export interface SeqEffect {
  kind: EffectKind;
  /** Input strips (A = first / below, B = second). */
  a: string;
  b: string;
  wipe: { type: 'single' | 'double' | 'iris' | 'clock'; angle: number; blur: number; reverse: boolean };
  /** Progress follows the strip (0 → 1) unless a fixed factor is set. */
  auto: boolean;
  factor: number;
}

export interface SeqStrip {
  id: string;
  name: string;
  type: StripType;
  /** 1 = bottom channel; higher channels draw on top. */
  channel: number;
  /** First frame on the timeline. */
  start: number;
  /** Visible length in frames. */
  length: number;
  /** Source frames skipped at the start (for scene strips: the first scene frame). */
  offset: number;
  /** Playback rate (retime): source frames per timeline frame. */
  speed: number;
  mute?: boolean;
  lock?: boolean;
  media?: string;
  /** Colour strip fill. */
  color?: string;
  text?: SeqText;
  blend: BlendMode;
  opacity: number;
  opacityKeys?: SeqKey[];
  transform: SeqTransform;
  colorBalance: SeqColorBalance;
  /** Audio strips: linear gain, pan −1…1, keyed volume. */
  volume?: number;
  volumeKeys?: SeqKey[];
  pan?: number;
  effect?: SeqEffect;
  /** Scene strips: fast raster or the final render engine, compositor on / off. */
  scene?: { quality: 'fast' | 'final'; compositor: boolean };
}

export interface SeqMedia {
  id: string;
  name: string;
  kind: 'image' | 'imageseq' | 'movie' | 'audio';
  /** Data URL of the file (image sequences use `frames`). */
  url: string;
  frames?: string[];
  w: number;
  h: number;
  /** Seconds (movies, sounds). */
  duration: number;
  /** Movie frame rate when known. */
  fps?: number;
}

export interface SequencerData {
  strips: SeqStrip[];
  media: SeqMedia[];
  /** Output range (defaults to the scene range). */
  start: number;
  end: number;
}
