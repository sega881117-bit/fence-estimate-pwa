import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { deriveFenceUnitPrice } from '../lib/target-fence-price.mjs';

// Exercise the actual component calculation, including all shared add-ons.
const source = readFileSync(new URL('../app/page.tsx', import.meta.url), 'utf8');
const helpers = source.slice(source.indexOf('const materials ='), source.indexOf('export default function Home'));
const calculation = source.split('const quote = useMemo(() => {')[1].split('}, [s, prices]);')[0];
const context = vm.createContext({ deriveFenceUnitPrice });
const fixture = "const prices = {profile_single_2_0: 2100, picket_single_1_8: 2150, delivery_0_60: 6000, delivery_61_120: 8000, delivery_121_plus: 12000, swing_3_4: 17000, swing_5: 23000, sliding_3_4: 70000, sliding_5: 75000, wicket_adjacent: 13000, wicket_separate: 15000};";
vm.runInContext(ts.transpileModule(helpers + '\n' + fixture + '\nfunction calculate(s: State) {' + calculation + '\n}\nfunction fixedFor(s: State) { return fixedTotalFor(s, prices); }\nfunction slidingFor(s: State) { return slidingUnitFor(s, prices); }', { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText, context);
const run = expression => JSON.parse(JSON.stringify(vm.runInContext(expression.replaceAll('fixedTotalFor(', 'fixedFor(').replaceAll('slidingUnitFor(', 'slidingFor('), context)));
assert.deepEqual(run('materials.mesh3d.heights'), ['1.7', '2']);
assert.deepEqual(run('Object.keys(materials.mesh3d.priceKeys)'), ['2', '1.7']);
const oldMesh = "{ ...initial, material:'mesh3d', height:'1.8', extraSections:[{id:'second', material:'mesh3d',height:'1.8',length:20,fencePrice:2200}] }";
const correctedMesh = run('normalizeMeshHeights(' + oldMesh + ')');
assert.equal(correctedMesh.height, '1.7');
assert.equal(correctedMesh.extraSections[0].height, '1.7');
assert.equal(correctedMesh.extraSections[0].fencePrice, 2200);
assert.equal(run("normalizeMeshHeights({...initial,material:'mesh3d',height:'2'}).height"), '2');
assert.equal(run("normalizeMeshHeights({...initial,height:'1.8'}).height"), '1.8');
assert.equal(run('(() => { const state = ' + oldMesh + '; normalizeMeshHeights(state); return state.height === "1.8" && state.extraSections[0].height === "1.8"; })()'), true);
const normalizedQuote = run('calculate(normalizeMeshHeights({...'+ oldMesh + ", mode:'fence', fencePrice:2000}))");
assert.match(normalizedQuote.list[0].title, /1,7/);
assert.match(normalizedQuote.list[0].details.join(' '), /2,9/);
assert.equal(normalizedQuote.list[0].unitPrice, 2000);
console.log('PASS: 3D offers only 1.7m/2m; old 1.8m drafts migrate without mutating saved snapshots or other materials');
const twoWidths = "{ ...initial, swingWidth: '5', swingCount: 1, extraSwingGates: [{id: 'gate-4m', width: '4', count: 1, price: ''}] }";
const twoGateQuote = run('calculate(' + twoWidths + ')');
const swingRows = twoGateQuote.list.filter(item => item.title.startsWith('Каркас распашных ворот'));
assert.deepEqual(swingRows.map(item => [item.quantity, item.unitPrice, item.amount]), [[1, 23000, 23000], [1, 17000, 17000]]);
assert.match(swingRows[0].title, /5×2/);
assert.match(swingRows[1].title, /4×2/);
assert.equal(twoGateQuote.total, 208000);
assert.equal(run('fixedTotalFor(' + twoWidths + ')'), 61000);
assert.equal(run('calculate({ ...' + twoWidths + ', targetTotal: 300000 })').total, 300000);
assert.match(run('autoCalculationName(' + twoWidths + ')'), /ворота ×2/);
const manualGateQuote = run('calculate({ ...' + twoWidths + ", swingPrice: 25000, extraSwingGates: [{id:'second', width:'4', count:2, price:16000}] })");
assert.deepEqual(manualGateQuote.list.filter(item => item.title.startsWith('Каркас распашных ворот')).map(item => item.amount), [25000, 32000]);
assert.equal(run('calculate({ ...' + twoWidths + ', swingEnabled: false })').total, 168000);
assert.equal(run('calculate({ ...' + twoWidths + ", mode:'fence' })").total, 155000);
assert.equal(run("swingUnitFor({id:'wide', width:'4.5', count:1, price:''}, prices)"), null);
assert.equal(run("swingUnitFor({id:'wide', width:'4.5', count:1, price:19000}, prices)"), 19000);
assert.equal(run('calculate({ ...initial, extraSwingGates: undefined })').total, 185000);
assert.equal(run('(() => { const state = ' + twoWidths + '; const before = JSON.stringify(state); calculate(state); return JSON.stringify(state) === before; })()'), true);
console.log('PASS: separate 5m + 4m swing gates, independent prices/counts, target totals, naming, disabled/fence-only modes and legacy state');
const input = "{ ...initial, length: 40, extraSections: [{ id: 'second', material: 'picket_single', height: '1.8', length: 30, fencePrice: '' }] }";
const mixed = run('calculate(' + input + ')');
assert.equal(mixed.list[0].amount, 84000);
assert.equal(mixed.list[1].amount, 64500);
assert.match(mixed.list[1].title, /1,8/);
assert.equal(mixed.list.filter(item => item.title === 'Доставка').length, 1);
assert.equal(mixed.list.at(-1).amount, 8000);
assert.equal(mixed.total, 186500);
assert.equal(run('calculate({ ...' + input + ", mode: 'fence' })").total, 156500);
assert.equal(run('calculate({ ...' + input + ", deliveryPrice: 7000 })").total, 185500);
const target = run('calculate({ ...' + input + ", targetTotal: 200000, targetSection: 'second' })");
assert.equal(target.total, 200000);
assert.equal(target.list[0].amount, 84000);
assert.equal(target.list[1].amount, 78000);
assert.equal(target.list[1].unitPrice, 2600);
assert.equal(run('calculate({ ...' + input + ", targetTotal: 200000, targetSection: 'first' })").total, 200000);
assert.ok(run('calculate({ ...' + input + ", targetTotal: 10000 })").targetError);
assert.equal(run('calculate({ ...initial, length: 70 })').total, 185000);
assert.equal(run("calculate({ ...initial, length: 40, extraSections: [{ id: 'second', material: 'picket_single', height: '2', length: 90, fencePrice: 3000 }] })").list.at(-1).amount, 12000);
const doublePicket = run("calculate({ ...initial, material: 'picket_double_single', height: '1.8', length: 20, fencePrice: 2550, swingEnabled: false, wicket: 'none' })");
assert.equal(doublePicket.list[0].unitPrice, 2550);
assert.equal(doublePicket.list[0].amount, 51000);
assert.match(doublePicket.list[0].title, /двухстороннее/);
assert.match(doublePicket.list[0].details.join(' '), /зазор 3 см/);
assert.match(doublePicket.list[0].details.join(' '), /Эмаль Dali 3в1/);
console.log('PASS: multiple materials, heights, delivery tiers, manual prices, target totals, legacy single section');

for (const [width, expected] of [['4', 100000], ['5', 110000]]) {
  const options = "{ ...initial, slidingEnabled: true, slidingAutomation: true, slidingWidth: '" + width + "', slidingCount: 2 }";
  const quote = run('calculate(' + options + ')');
  const gates = quote.list.find(item => item.title.startsWith('Откатные'));
  assert.equal(gates.unitPrice, expected);
  assert.equal(gates.amount, expected * 2);
  assert.match(gates.title, /RTech 1000/);
  assert.match(gates.details.join(' '), /2 пульта, сигнальная лампа/);
  assert.match(gates.details.join(' '), /длина 2 м/);
  assert.equal(run('fixedTotalFor(' + options + ')'), quote.total - quote.list[0].amount);
  const target = run('calculate({ ...' + options + ', targetTotal: 500000 })');
  assert.equal(target.total, 500000);
  assert.equal(target.list.find(item => item.title.startsWith('Откатные')).amount, expected * 2);
}
assert.equal(run("slidingUnitFor({ ...initial, slidingAutomation: false, slidingWidth: '4' })"), 70000);
assert.equal(run("slidingUnitFor({ ...initial, slidingAutomation: false, slidingWidth: '5' })"), 75000);
assert.equal(run("slidingUnitFor({ ...initial, slidingAutomation: true, slidingWidth: '4.5' })"), null);
assert.equal(run("slidingUnitFor({ ...initial, slidingAutomation: true, slidingWidth: '4.5', slidingPrice: 105000 })"), 105000);
assert.equal(run("calculate({ ...initial, slidingEnabled: false, slidingAutomation: true })").total, run('calculate(initial)').total);
console.log('PASS: automated sliding gates, quantities, description, manual prices and target totals');

const trimQuote = run('calculate({ ...initial, pTrim: 20 })');
const trim = trimQuote.list.find(item => item.title === 'Декоративная П-планка');
assert.equal(trim.quantity, 20);
assert.equal(trim.unitPrice, 250);
assert.equal(trim.amount, 5000);
assert.equal(trimQuote.total, run('calculate(initial)').total + 5000);
assert.equal(run('fixedTotalFor({ ...initial, pTrim: 20 })'), trimQuote.total - trimQuote.list[0].amount);
assert.equal(run('calculate({ ...initial, pTrim: 20, targetTotal: 200000 })').total, 200000);
assert.equal(run('calculate({ ...initial, pTrim: 2.5 })').list.find(item => item.title === 'Декоративная П-планка').amount, 625);
assert.ok(!run('calculate(initial)').list.some(item => item.title === 'Декоративная П-планка'));
console.log('PASS: P-trim quantity, fractional metres, total and target-total calculation');

const paintQuote = run('calculate({ ...initial, paint: 66 })');
const paint = paintQuote.list.find(item => item.title === 'Покраска каркаса Эмаль 3в1 по металлу');
assert.equal(paint.unit, 'м.п.');
assert.equal(paint.unitPrice, 300);
assert.equal(paint.amount, 19800);
assert.equal(paintQuote.total, run('calculate(initial)').total + 19800);
assert.equal(run('fixedTotalFor({ ...initial, paint: 66 })'), paintQuote.total - paintQuote.list[0].amount);
assert.equal(run('calculate({ ...initial, paint: 66, targetTotal: 250000 })').total, 250000);
console.log('PASS: frame painting price, description and target-total calculation');

// Picket gaps are per-section specifications, not an unapproved price modifier.
for (const [material, min, standard] of [['picket_single', 1, 3], ['picket_chess', 4, 7]]) {
  assert.deepEqual(run(`gapSettingsFor('${material}')`), { min, step: 0.5, defaultValue: standard });
  const base = `{ ...initial, material:'${material}', fencePrice:3000 }`;
  const original = run(`calculate(${base})`);
  assert.match(original.list[0].details[0], new RegExp(`зазор ${standard} см`));
  for (const gap of [min, min + 0.5, standard, standard + 0.5, 12.5]) {
    const changed = run(`calculate({ ...${base}, gapCm:${gap} })`);
    assert.ok(changed.list[0].details[0].includes(`зазор ${String(gap).replace('.', ',')} см`));
    assert.equal(changed.total, original.total);
    assert.equal(changed.list[0].unitPrice, original.list[0].unitPrice);
    assert.equal(run(`calculate({ ...${base}, gapCm:${gap}, targetTotal:300000 })`).total, 300000);
  }
  for (const invalid of ["''", 'undefined', 'null', 'NaN', 'Infinity', String(min - 0.5), String(min + 0.1)]) {
    assert.equal(run(`gapFor('${material}', ${invalid})`), standard);
  }
}
for (const material of ['profile_one', 'profile_two', 'mesh3d', 'chainlink', 'frame', 'picket_double_single']) {
  assert.equal(run(`gapSettingsFor('${material}')`), null);
}
const differentGaps = `{ ...initial, material:'picket_single', fencePrice:3000, gapCm:1.5, extraSections:[{id:'chess', material:'picket_chess', height:'2', length:20, fencePrice:4000, gapCm:4.5}] }`;
const gapQuote = run(`calculate(${differentGaps})`);
assert.match(gapQuote.list[0].details[0], /зазор 1,5 см/);
assert.match(gapQuote.list[1].details[0], /зазор 4,5 см/);
assert.equal(run(`calculate(JSON.parse(JSON.stringify(${differentGaps})))`).list[1].details[0], gapQuote.list[1].details[0]);
assert.ok(source.includes('min={settings.min} step={settings.step}'));
assert.ok(source.includes('gapInput(s.material, s.gapCm'));
assert.ok(source.includes('gapInput(section.material, section.gapCm'));
console.log('PASS: 1cm/4cm minimum gaps, 0.5cm steps, 3cm/7cm defaults, per-section persistence, legacy drafts and unchanged prices');
