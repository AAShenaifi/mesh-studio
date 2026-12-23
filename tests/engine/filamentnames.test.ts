// Filament Inventory: typed filament names and their corrections (src/filament/correct.ts).
import { check, summary } from './harness';
import { fixBrand, fixColour, readFilament, swatchOf, type Described } from '../../src/filament/correct';
import { MATERIALS } from '../../src/slicer/data/materials';

const known = [...MATERIALS.map((m) => m.id), 'w50-pla', 'w50-petg', 'w50-tpu'];
const reads = (text: string, want: Described) => {
  const got = readFilament(text, known);
  const ok = (['material', 'brand', 'colorName', 'grams'] as const).every((k) => got[k] === want[k]);
  check(ok, `"${text}" reads as ${JSON.stringify(want)}${ok ? '' : `, got ${JSON.stringify(got)}`}`);
};
reads('esun pla plus blak 1kg', { material: 'pla-plus', brand: 'eSUN', colorName: 'Black', grams: 1000 });
reads('black PLA+ esum', { material: 'pla-plus', brand: 'eSUN', colorName: 'Black' });
reads('bamboo lab pet-g hf gren 500 g', { material: 'petg-hf', brand: 'Bambu Lab', colorName: 'Green', grams: 500 });
reads('Sunlou silk pla gold', { material: 'pla-silk', brand: 'SUNLU', colorName: 'Gold' });
reads('pteg orenge', { material: 'petg', colorName: 'Orange' });
reads('polymaker nylon 6 carbon fiber', { material: 'pa6-cf', brand: 'Polymaker' });
reads('tpu 98a red overture 0.5kg', { material: 'tpu98', brand: 'Overture', colorName: 'Red', grams: 500 });
reads('tpu', { material: 'tpu95' });
reads('asb witte', { material: 'abs', colorName: 'White' });
reads('matte black pla', { material: 'pla', colorName: 'Matte black' });
reads('pla matte light blue', { material: 'pla-matte', colorName: 'Light blue' });
reads('bcn3d pla 2.85 mm white 750g', { material: 'w50-pla', brand: 'BCN3D', colorName: 'White', grams: 750 });
reads('Noname PLA red', { material: 'pla', brand: 'Noname', colorName: 'Red' });
reads('hyper pla gray', { material: 'creality-hyper-pla', brand: 'Creality', colorName: 'Gray' });
reads('pc', { material: 'pc' });
reads('asa', { material: 'asa' });
reads('', {});
check(fixBrand('bambo lab') === 'Bambu Lab' && fixBrand('prusa') === 'Prusament' && fixBrand('ELEGO') === 'Elegoo', 'brand misspellings');
check(fixBrand('Hello3D') === 'Hello3D' && fixBrand(' Mine ') === 'Mine', 'an unknown brand stays as typed');
check(fixColour('mate blak') === 'Matte black' && fixColour('Purpel') === 'Purple' && fixColour('sliver') === 'Silver', 'colour misspellings');
check(fixColour('Cold White') === 'Cold White' && fixColour('Gray') === 'Gray' && fixColour('Mistral') === 'Mistral' && fixColour('') === '', 'right and unknown colour names stay as typed');
check(swatchOf('Matte black') === '#1c1c1e' && swatchOf('Dark green') !== swatchOf('green') && swatchOf('Mistral') === undefined, 'the swatch follows the colour name');
check(MATERIALS.filter((m) => m.brand === 'Generic').every((m) => readFilament(m.name.replace(/\s*\(.*\)/, '').replace(/^PEI \/ .*/, 'ULTEM'), known).material === m.id), 'every generic type is found by its own name');
process.exit(summary());
