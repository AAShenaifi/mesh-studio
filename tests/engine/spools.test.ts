// Filament Inventory: the spool store (src/slicer/spools.ts) and the P2S prints still to log (src/filament/p2sPrints.ts).
import { check, summary } from './harness';

const mem = new Map<string, string>([['mesh-studio:spools', JSON.stringify({
  spools: [{ id: 'old', name: 'Old', material: 'pla', color: '#fff', total: 1000, remaining: 900, costPerKg: 20 }],
  log: [{ at: 1, job: 'A (exported)', spool: 'old', grams: 100, cost: 2 }],
})]]);
Object.defineProperty(globalThis, 'localStorage', { value: { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); } }, configurable: true });
// loaded after the storage above is in place
const { useSpools, gramsOfMetres, stockLevel, newSpool, isLogged } = await import('../../src/slicer/spools');
const { unlogged, guessGrams, printRef } = await import('../../src/filament/p2sPrints');

const st = () => useSpools.getState();
const spool = (id: string) => st().spools.find((s) => s.id === id)!;
const near = (a: number, b: number) => Math.abs(a - b) < 0.01;

check(near(spool('old').remaining, 900) && !!st().log[0]!.id, 'data saved by earlier versions loads, its log entries get ids');
st().editUse(st().log[0]!.id, { grams: 60 });
check(near(spool('old').remaining, 940), 'correcting an old entry corrects the spool');

st().save({ ...newSpool('pla-plus'), id: 'a', name: 'A' });
st().save({ ...newSpool('petg'), id: 'b', name: 'B' });
st().addUse({ spool: 'a', file: 'x.3mf', grams: 250 });
st().addUse({ spool: 'a', file: 'y.3mf', grams: 50 });
check(near(spool('a').remaining, 700), 'two logged prints: 1000 - 250 - 50 = 700 g');
const y = st().log.find((e) => e.file === 'y.3mf')!;
st().editUse(y.id, { grams: 80 });
check(near(spool('a').remaining, 670), 'editing a print changes what is left');
st().editUse(y.id, { spool: 'b' });
check(near(spool('a').remaining, 750) && near(spool('b').remaining, 920), 'moving a print to another spool corrects both');
st().removeUse(y.id);
check(near(spool('b').remaining, 1000), 'deleting a print gives its filament back');
st().addUse({ spool: 'a', file: 'big', grams: 800 });
check(spool('a').remaining === 0 && near(spool('a').over!, 50) && stockLevel(spool('a'), 200) === 'empty', 'a spool never goes below 0 g');
st().removeUse(st().log.find((e) => e.file === 'big')!.id);
check(near(spool('a').remaining, 750), 'deleting the print that overran gives back the right weight');
check(stockLevel({ ...spool('a'), remaining: 199 }, 200) === 'low' && stockLevel({ ...spool('a'), remaining: 200 }, 200) === 'ok', 'low under the limit');

// a sliced job: filament 1 is on spool b, filament 2 on none
st().assign(0, 'b');
const r = {
  fileName: 'Cube', parsed: { filament: [10000, 10000] }, slots: [{ material: 'petg', color: '#fff' }, { material: 'pla', color: '#000' }],
  materials: [{ id: 'petg', density: 1.27, price: 22 }, { id: 'pla', density: 1.24, price: 20 }], stack: { get: () => 1.75, extruderCount: 2 },
} as never;
const done = st().deduct(r, 'sent to P2S');
check(isLogged(r) && done.length === 1 && near(spool('b').remaining, 1000 - gramsOfMetres(10, 1.27)), `a sent slice comes off its spool (${gramsOfMetres(10, 1.27).toFixed(2)} g for 10 m PETG)`);
const loose = st().log.filter((e) => !e.spool);
check(loose.length === 1 && near(loose[0]!.grams, gramsOfMetres(10, 1.24)), 'filament with no spool waits in the log');
check(st().deduct(r, 'exported').length === 0 && st().log.filter((e) => e.file === 'Cube').length === 2, 'the same slice is logged once');
st().editUse(loose[0]!.id, { spool: 'a' });
check(near(spool('a').remaining, 750 - gramsOfMetres(10, 1.24)), 'putting it on a spool takes it off there');

// the printer's own history
const now = Date.now();
const p = (job: string, percent: number, min = 0) => ({ job, result: 'finished', percent, started: now + min * 60e3, ended: now + (min + 60) * 60e3 });
const list = [p('Cube', 100), p('Cube', 50, 600), p('Other', 100, 900), p('Nothing', 0, 1000)];
check(unlogged(list, st().log, []).map((x) => x.percent).join() === '50,100', 'a print this app sent is not offered again; a later reprint and prints from elsewhere are');
check(near(guessGrams(list[1]!, st().log)!, 14.9) && guessGrams(list[2]!, st().log) === null, `weight guessed from the same file, by progress (${guessGrams(list[1]!, st().log)} g)`);
st().addUse({ spool: 'a', file: 'Other', grams: 5, ref: printRef(list[2]!) });
check(unlogged(list, st().log, [printRef(list[1]!)]).length === 0, 'logged and ignored prints are gone from the list');

const saved = JSON.parse(mem.get('mesh-studio:spools')!);
check(saved.spools.length === 3 && saved.log.length === st().log.length, 'everything is saved');
st().remove('a');
check(!st().log.some((e) => e.spool === 'a') && st().log.some((e) => e.spool === 'b'), 'deleting a spool deletes only its own log');
process.exit(summary());
