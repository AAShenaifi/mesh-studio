// Phase 32: print time and filament cost estimate — numbers for a 20 mm cube, layer height and printer change them, choices persist.
import { launch, ok, finish, settle } from './harness.mjs';

const BASE_URL = process.argv[2] || 'http://localhost:5173/';
const { browser, page, problems } = await launch(BASE_URL);
await page.evaluate(() => window.__meshStudio.tools.addPrimitive('box', [20, 20, 20], 64, 0));
await settle(page);
await page.getByRole('tab', { name: 'Edit' }).click();
await page.waitForSelector('[data-testid=an-time]');
const time = () => page.textContent('[data-testid=an-time]');

// Bambu, 0.2 mm, PLA 15 %: 2832 mm³ at 8 mm³/s + 100 layers × 3 s = 654 s
ok(/≈ 11 min/.test(await time()), 'cube on a Bambu at 0.2 mm: ' + (await time()));
await page.getByTestId('weight').getByLabel('Layer height').selectOption({ label: '0.12 mm' });
ok(/≈ 18 min/.test(await time()), 'finer layers take longer: ' + (await time()));
await page.getByTestId('weight').getByLabel('Printer').selectOption({ label: 'Ender-3 / bed slinger' });
ok(/≈ 43 min/.test(await time()), 'a slower printer takes longer: ' + (await time()));
await page.locator('#an-price').fill('100');
ok(/≈ 0\.35/.test(await page.textContent('[data-testid=an-cost]')), 'filament cost at 100 / kg: ' + (await page.textContent('[data-testid=an-cost]')));
await page.getByTestId('weight').getByLabel('Infill').selectOption({ label: '100% infill' });
ok(/≈ 0\.99/.test(await page.textContent('[data-testid=an-cost]')), 'solid cube costs more: ' + (await page.textContent('[data-testid=an-cost]')));

// the choices are remembered
await page.evaluate(() => window.__meshStudio.project.flush());
await page.reload();
await page.waitForFunction(() => window.__meshStudio && window.__meshStudio.project.store.getState().ready);
await settle(page);
await page.evaluate(() => { const s = window.__meshStudio.scene.getState(); s.select([s.objects[0].id]); });
await page.getByRole('tab', { name: 'Edit' }).click();
await page.waitForSelector('[data-testid=an-time]');
ok((await page.getByTestId('weight').getByLabel('Printer').inputValue()) === '3' && (await page.locator('#an-price').inputValue()) === '100', 'printer and price are remembered after a reload');

// 2 h+ formatting on a big part
await page.evaluate(() => window.__meshStudio.tools.addPrimitive('box', [120, 120, 60], 64, 0));
await settle(page);
await page.getByTestId('weight').getByLabel('Printer').selectOption({ label: 'Bambu Lab (X1 / P1 / A1)' });
await page.getByTestId('weight').getByLabel('Layer height').selectOption({ label: '0.2 mm' });
await page.getByTestId('weight').getByLabel('Infill').selectOption({ label: '15% infill' });
ok(/≈ \d+ h \d\d min/.test(await time()), 'long prints show hours: ' + (await time()));

await finish(browser, problems);
