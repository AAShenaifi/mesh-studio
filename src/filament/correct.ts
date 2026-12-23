// Reads filament the way people type it ("esun pla plus blak 1kg") and corrects common misspellings of
// brands, types and colours. A word it does not know is kept as typed, never replaced by a guess.

export const BRANDS = [
  'Bambu Lab', 'eSUN', 'SUNLU', 'Polymaker', 'Prusament', 'Overture', 'Elegoo', 'Creality', 'Anycubic', 'Hatchbox', 'Inland', 'JAYO', 'Geeetech', 'ERYONE', 'AMOLEN', 'colorFabb', 'Fillamentum',
  'Kingroon', 'Duramic', 'MatterHackers', 'Proto-pasta', 'NinjaTek', 'Extrudr', 'Spectrum', 'Fiberlogy', 'Devil Design', 'AzureFilm', 'ZIRO', 'TTYT3D', 'CC3D', 'Flashforge', 'Siraya Tech',
  '3DXTech', 'BCN3D', 'UltiMaker', 'BASF', 'Verbatim', 'Raise3D', 'Push Plastic', 'Atomic Filament', 'Voxelab', 'Tinmorry', 'R3D', 'Kexcelled', 'ROSA3D', 'Nobufil', 'add:north', 'Recreus',
  'FormFutura', 'Winkle', 'Smartfil', 'GST3D', '3D-Fuel', 'Qidi', 'Snapmaker', 'Amazon Basics',
];
const BRAND_ALIASES: Record<string, string> = {
  bambu: 'Bambu Lab', bambulabs: 'Bambu Lab', bbl: 'Bambu Lab', bamboo: 'Bambu Lab', bamboolab: 'Bambu Lab', prusa: 'Prusament', polymaker3d: 'Polymaker', ultimaker: 'UltiMaker',
  esun3d: 'eSUN', bcn: 'BCN3D', protopasta: 'Proto-pasta', ninjaflex: 'NinjaTek', sunlufilament: 'SUNLU',
};

/** Colour words and the swatch they stand for; '' is a word that only describes ("matte"). */
const COLOUR_WORDS: Record<string, string> = {
  black: '#1c1c1e', white: '#f4f4f2', grey: '#8c9099', gray: '#8c9099', silver: '#c3c7cc', red: '#d62828', orange: '#f27a1a', yellow: '#f7cf1d', green: '#2f9e44', teal: '#12a5a0', blue: '#1f6fd6',
  purple: '#7a43b6', pink: '#ef6fa8', brown: '#7a4b2a', beige: '#dcc7a1', gold: '#c99a2e', natural: '#eee6d2', ivory: '#f3ead3', cream: '#f5e9c8', navy: '#1d2f5f', cyan: '#19b5d8', magenta: '#d6247f',
  violet: '#7a3fc4', lavender: '#b59be0', turquoise: '#2bbfb3', olive: '#6b7234', lime: '#a4d233', mint: '#9fdcc0', maroon: '#6d1f2a', burgundy: '#6d1f35', copper: '#b8703d', bronze: '#8f6b3a',
  charcoal: '#3a3d42', khaki: '#b3a271', peach: '#f6b896', coral: '#f4766a', salmon: '#f08a78', rose: '#e0708f', sand: '#d9c39a', tan: '#c8a67a', chocolate: '#4d2f1f', skin: '#e8bd9b', bone: '#e8dfc9',
  transparent: '#dfe7ea', clear: '#dfe7ea', translucent: '#dfe7ea', rainbow: '#d94fa0',
  matte: '', light: '', dark: '', sky: '', forest: '', army: '', royal: '', neon: '', fluorescent: '', galaxy: '', sparkle: '', glitter: '', metallic: '', pastel: '', marble: '', bright: '', deep: '', pearl: '', ash: '', cold: '', warm: '', space: '', jade: '', blood: '', fire: '', ice: '', stone: '', multicolor: '', dual: '', bold: '',
};
const WORD_ALIASES: Record<string, string> = { gren: 'green', grean: 'green', grn: 'green', witte: 'white', wight: 'white', blu: 'blue', bleu: 'blue', rad: 'red', blk: 'black', wht: 'white', gry: 'grey', turqoise: 'turquoise', turquise: 'turquoise', mat: 'matte', matt: 'matte', transperant: 'transparent', transparant: 'transparent', flourescent: 'fluorescent', florescent: 'fluorescent' };

const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9+]/g, '');

/** Edits between two words; swapped neighbours count as one. */
export function distance(a: string, b: string) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i ? (j ? 0 : i) : j)));
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i]![j] = Math.min(d[i]![j]!, d[i - 2]![j - 2]! + 1);
  }
  return d[a.length]![b.length]!;
}

/** The one word close enough to be meant, or undefined when none or several are. */
function closest(word: string, words: string[], means = (w: string) => w): string | undefined {
  if (word.length < 4) return undefined;
  const allowed = word.length >= 8 ? 2 : 1;
  const hits = words.filter((w) => w[0] === word[0] && w.length >= 4).map((w) => ({ w, d: distance(word, w) })).filter((h) => h.d <= allowed).sort((a, b) => a.d - b.d);
  const best = hits.filter((h) => h.d === hits[0]!.d);
  return best[0] && best.every((h) => means(h.w) === means(best[0]!.w)) ? best[0].w : undefined;
}

const brandKeys = new Map<string, string>([...BRANDS.map((b) => [key(b), b] as const), ...Object.entries(BRAND_ALIASES)]);
function findBrand(text: string, fuzzy = true): string | undefined {
  const k = key(text);
  const near = fuzzy && !brandKeys.has(k) ? closest(k, [...brandKeys.keys()], (w) => brandKeys.get(w)!) : undefined;
  return brandKeys.get(near ?? k);
}
/** "esum" gives "eSUN"; a brand it does not know stays as typed. */
export const fixBrand = (text: string) => findBrand(text) ?? text.trim();

const colourWord = (w: string) => {
  const k = key(w);
  if (k in COLOUR_WORDS) return k;
  return WORD_ALIASES[k] ?? closest(k, Object.keys(COLOUR_WORDS));
};
/** "mate blak" gives "Matte black". Words it does not know stay as typed. */
export function fixColour(text: string) {
  const out = text.trim().split(/\s+/).map((w) => { const c = colourWord(w); return c && c !== key(w) ? c : w; }).join(' ');
  return out.charAt(0).toUpperCase() + out.slice(1);
}
/** The swatch for a colour name: its last real colour word, lighter or darker when it says so. */
export function swatchOf(name: string): string | undefined {
  const words = name.toLowerCase().split(/\s+/).map((w) => colourWord(w));
  const hex = words.map((w) => (w ? COLOUR_WORDS[w] : '')).filter(Boolean).pop();
  if (!hex) return undefined;
  const to = words.includes('light') || words.includes('sky') || words.includes('pastel') ? 255 : words.includes('dark') || words.includes('forest') || words.includes('army') ? 0 : -1;
  if (to < 0) return hex;
  return '#' + [1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * 0.6 + to * 0.4).toString(16).padStart(2, '0')).join('');
}

// Types: [pattern, material id], the special ones first. Ids are those of src/slicer/data/materials.ts.
const cf = '[\\s-]*(?:cf\\d*|carbon(?:[\\s-]*fib(?:er|re))?)', gf = '[\\s-]*(?:gf\\d*|glass(?:[\\s-]*fib(?:er|re))?)';
const PLA = '(?:pla|plla|plaa|lpa)', PETG = '(?:pet[\\s-]?g|pteg|petgg|peteg|ptg|pegt)', ABS = '(?:abs|asb|abbs)', TPU = '(?:tpu|tup|tpuu)', PA = '(?:pa|nylon|nilon|nylong|nylone|polyamide)';
const TYPES: Array<[RegExp, string]> = ([
  [`support(?:[\\s-]*for)?[\\s-]*${PLA}`, 'support-pla'],
  [`${PLA}[\\s-]*basic`, 'bambu-pla-basic'], [`hyper[\\s-]*${PLA}`, 'creality-hyper-pla'], [`poly[\\s-]?terra(?:[\\s-]*${PLA})?`, 'polyterra-pla'],
  [`${PLA}${cf}`, 'pla-cf'], [`${PLA}${gf}`, 'pla-gf'],
  [`(?:silk(?:y)?[\\s-]*${PLA}\\+?|${PLA}\\+?[\\s-]*silk(?:y)?|silk)`, 'pla-silk'],
  [`(?:mat(?:te|t)?[\\s-]*${PLA}\\+?|${PLA}\\+?[\\s-]*mat(?:te|t)?)`, 'pla-matte'],
  [`(?:wood(?:en)?[\\s-]*${PLA}|${PLA}[\\s-]*wood)`, 'pla-wood'],
  [`(?:glow(?:[\\s-]*in[\\s-]*the[\\s-]*dark)?[\\s-]*${PLA}|${PLA}[\\s-]*glow(?:[\\s-]*in[\\s-]*the[\\s-]*dark)?)`, 'pla-glow'],
  [`(?:marble[\\s-]*${PLA}|${PLA}[\\s-]*marble)`, 'pla-marble'], [`(?:metal[\\s-]*${PLA}|${PLA}[\\s-]*metal)`, 'pla-metal'],
  [`(?:(?:high[\\s-]*speed|hs|rapid)[\\s-]*${PLA}\\+?|${PLA}\\+?[\\s-]*(?:high[\\s-]*speed|hs|rapid))`, 'pla-hs'],
  [`(?:${PLA}[\\s-]*(?:\\+|plus|pluss|plu|pls|pro)|tough[\\s-]*${PLA})`, 'pla-plus'],
  [`${PETG}${cf}`, 'petg-cf'], [`${PETG}[\\s-]*(?:hf|high[\\s-]*flow|high[\\s-]*speed|hs|rapid)`, 'petg-hf'], [PETG, 'petg'], ['pctg', 'pctg'], [`pet${cf}`, 'pet-cf'],
  [`pc[\\s/-]*${ABS}`, 'pc-abs'], [`${ABS}${gf}`, 'abs-gf'], [`${ABS}${cf}`, 'abs-cf'], [ABS, 'abs'], [`asa${cf}`, 'asa-cf'], ['asa', 'asa'],
  [`${TPU}[\\s-]*98[\\s-]*a?`, 'tpu98'], [`${TPU}[\\s-]*90[\\s-]*a?`, 'tpu90'], [`${TPU}[\\s-]*85[\\s-]*a?`, 'tpu85'], [`${TPU}(?:[\\s-]*95[\\s-]*a?)?`, 'tpu95'],
  [`pa[\\s-]?ht${cf}`, 'paht-cf'], [`${PA}[\\s-]?12${cf}`, 'pa12-cf'], [`${PA}[\\s-]?6${cf}`, 'pa6-cf'], [`${PA}[\\s-]?6${gf}`, 'pa6-gf'], [`${PA}${cf}`, 'pa-cf'], [PA, 'pa'],
  [`(?:pc|polycarbonate)${cf}`, 'pc-cf'], ['(?:pc|polycarbonate)', 'pc'], [`(?:pp|polypropylene)${gf}`, 'pp-gf'], ['(?:pp|polypropylene)', 'pp'], [`pps${cf}`, 'pps-cf'],
  ['pvb', 'pvb'], ['(?:pom|delrin|acetal)', 'pom'], ['(?:ultem|pei)', 'ultem'], ['peek', 'peek'], ['hips', 'hips'], ['pva', 'pva'], ['bvoh', 'bvoh'], [PLA, 'pla'],
] as Array<[string, string]>).map(([p, id]) => [new RegExp(`(?<![a-z0-9])${p}(?![a-z0-9+])`, 'i'), id]);
/** The W50's 2.85 mm version of a type, where there is one. */
const W50: Record<string, string> = { pla: 'w50-pla', 'pla-plus': 'w50-tough-pla', petg: 'w50-petg', abs: 'w50-abs', asa: 'w50-asa', tpu98: 'w50-tpu', tpu95: 'w50-tpu', pa: 'w50-pa', 'paht-cf': 'w50-paht-cf', pp: 'w50-pp', 'pp-gf': 'w50-pp-gf', pc: 'w50-pc', pva: 'w50-pva', bvoh: 'w50-bvoh', hips: 'w50-hips' };

export interface Described { material?: string; brand?: string; colorName?: string; color?: string; grams?: number }

/** Reads a whole description in any order. `known` are the material ids the app offers. */
export function readFilament(text: string, known: string[]): Described {
  const out: Described = {};
  let s = ` ${text.replace(/[,;|_]+/g, ' ')} `;
  let thick = false;
  s = s.replace(/(?<![\d.])(1[.,]75|2[.,]85|3[.,]0|3)\s*mm\b|(?<![\d.])(?:1[.,]75|2[.,]85)(?![\d.])/gi, (m) => { thick ||= !/^1/.test(m); return ' '; });
  s = s.replace(/(?<![\d.])(\d+(?:[.,]\d+)?)\s*(kgs?|kilos?|g|gr|grams?)(?![a-z])/i, (_, n: string, u: string) => { out.grams = parseFloat(n.replace(',', '.')) * (/^k/i.test(u) ? 1000 : 1); return ' '; });
  for (const [re, id] of TYPES) {
    if (!re.test(s)) continue;
    const pick = thick && W50[id] && known.includes(W50[id]!) ? W50[id]! : id;
    if (!known.includes(pick)) continue;
    out.material = pick;
    s = s.replace(re, ' | ');
    break;
  }
  const words = s.replace(/(?<![a-z])(?:filament|spool|roll|color|colour)s?(?![a-z])/gi, ' ').split(/\s+/).filter(Boolean);
  // the brand: up to three words in a row, spelled right first
  search: for (const fuzzy of [false, true]) for (const n of [3, 2, 1]) for (let i = 0; i + n <= words.length; i++) {
    const part = words.slice(i, i + n);
    if (part.includes('|') || (n === 1 && key(part[0]!) in COLOUR_WORDS) || (fuzzy && n === 1 && colourWord(part[0]!))) continue;
    const b = findBrand(part.join(''), fuzzy);
    if (b) { out.brand = b; words.splice(i, n); break search; }
  }
  // an unknown word in front of the type is a brand the list does not have
  const at = words.indexOf('|');
  if (!out.brand && at > 0 && !words.slice(0, at).some((w) => colourWord(w))) out.brand = words.splice(0, at).join(' ');
  const colour = words.filter((w) => w !== '|').join(' ');
  if (colour) {
    out.colorName = fixColour(colour);
    const hex = swatchOf(out.colorName);
    if (hex) out.color = hex;
  }
  if (out.material === 'bambu-pla-basic') out.brand ??= 'Bambu Lab';
  if (out.material === 'creality-hyper-pla') out.brand ??= 'Creality';
  if (out.material === 'polyterra-pla') out.brand ??= 'Polymaker';
  return out;
}
