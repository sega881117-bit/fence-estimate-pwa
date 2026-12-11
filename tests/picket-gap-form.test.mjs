import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import vm from 'node:vm';
import ts from 'typescript';
import { deriveFenceUnitPrice } from '../lib/target-fence-price.mjs';
import * as history from '../lib/estimate-history.mjs';
import * as priceCache from '../lib/price-cache.mjs';

// Run the actual component and its event handlers without a browser, network,
// effects, or the user's localStorage. This is not a visual/browser test.
const source = readFileSync(new URL('../app/page.tsx', import.meta.url), 'utf8')
  .replace(/^import .*;\r?\n/gm, '')
  .replace('export default function Home()', 'function Home()');
const states = [];
const storage = new Map();
let cursor = 0;
const context = vm.createContext({
  ...history, ...priceCache, deriveFenceUnitPrice, structuredClone,
  crypto: { randomUUID },
  localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
  window: { scrollTo() {} },
  requestAnimationFrame: callback => callback(),
  React: { createElement: (type, props, ...children) => ({ type, props: { ...props, children: children.flat(Infinity) } }) },
  useState(initial) {
    const index = cursor++;
    if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial;
    return [states[index], update => { states[index] = typeof update === 'function' ? update(states[index]) : update; }];
  },
  useRef: current => ({ current }), useEffect() {}, useMemo: calculate => calculate(),
});
vm.runInContext(ts.transpileModule(source, { compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2020 } }).outputText, context);
const render = () => { cursor = 0; return vm.runInContext('Home()', context); };
const nodes = tree => tree && typeof tree === 'object' ? [tree, ...(tree.props?.children ?? []).flatMap(nodes)] : [];
const text = tree => typeof tree === 'string' || typeof tree === 'number' ? String(tree) : (tree?.props?.children ?? []).map(text).join('');
const labels = (tree, name) => nodes(tree).filter(node => node.type === 'label' && text(node).startsWith(name));
const controls = (tree, name) => labels(tree, name).map(label => nodes(label).find(node => ['input', 'select'].includes(node.type)));
const button = (tree, name) => nodes(tree).find(node => node.type === 'button' && text(node) === name);
const change = (control, value) => control.props.onChange({ target: { value: String(value) } });
const save = tree => nodes(tree).find(node => node.type === 'form').props.onSubmit({ preventDefault() {} });
const saved = () => JSON.parse(storage.get('fence-estimate-library-v1'));

let tree = render();
assert.equal(controls(tree, 'Зазор, см').length, 0);
change(controls(tree, 'Материал')[0], 'picket_single');
tree = render();
let gap = controls(tree, 'Зазор, см')[0];
assert.equal(gap.props.value, 3);
assert.equal(gap.props.min, 1);
assert.equal(gap.props.step, 0.5);
assert.equal(gap.props.inputMode, 'decimal');
assert.equal(gap.props.required, true);
assert.equal(gap.props.max, undefined);
change(gap, 1.5);
tree = render();
controls(tree, 'Зазор, см')[0].props.onBlur();
tree = render();
assert.equal(controls(tree, 'Зазор, см')[0].props.value, 1.5);
save(tree);
tree = render();
assert.match(text(tree), /зазор 1,5 см/);
const original = saved()[0];
assert.equal(original.state.gapCm, 1.5);

button(tree, '‹ Изменить расчёт').props.onClick();
tree = render();
change(controls(tree, 'Материал')[0], 'picket_chess');
tree = render();
gap = controls(tree, 'Зазор, см')[0];
assert.equal(gap.props.value, 7);
assert.equal(gap.props.min, 4);
assert.equal(gap.props.step, 0.5);
change(gap, 4.5);
tree = render();
button(tree, '+ Добавить участок забора').props.onClick();
tree = render();
assert.deepEqual(controls(tree, 'Зазор, см').map(node => node.props.value), [4.5, 3]);
change(controls(tree, 'Зазор, см')[1], 2.5);
change(controls(tree, 'Длина, м')[1], 20);
tree = render();
save(tree);
tree = render();
assert.match(text(tree), /зазор 4,5 см/);
assert.match(text(tree), /зазор 2,5 см/);
assert.equal(saved().length, 2);
assert.deepEqual(saved()[1], original);
const latest = saved()[0];
assert.equal(latest.state.gapCm, 4.5);
assert.equal(latest.state.extraSections[0].gapCm, 2.5);

// Restoring the serialized state retains both independent gaps.
button(tree, '‹ Изменить расчёт').props.onClick();
states[0] = structuredClone(latest.state);
tree = render();
assert.deepEqual(controls(tree, 'Зазор, см').map(node => node.props.value), [4.5, 2.5]);
change(controls(tree, 'Материал')[0], 'picket_single');
tree = render();
assert.deepEqual(controls(tree, 'Зазор, см').map(node => node.props.value), [3, 2.5]);
change(controls(tree, 'Зазор, см')[0], '');
tree = render();
assert.equal(controls(tree, 'Зазор, см')[0].props.value, '');
controls(tree, 'Зазор, см')[0].props.onBlur();
tree = render();
assert.equal(controls(tree, 'Зазор, см')[0].props.value, 3);
change(controls(tree, 'Материал')[1], 'picket_chess');
tree = render();
assert.deepEqual(controls(tree, 'Зазор, см').map(node => node.props.value), [3, 7]);
change(controls(tree, 'Материал')[0], 'profile_one');
tree = render();
assert.equal(controls(tree, 'Зазор, см').length, 1);
button(tree, 'Сбросить параметры').props.onClick();
tree = render();
assert.equal(controls(tree, 'Зазор, см').length, 0);
assert.equal(saved().length, 2);
console.log('PASS: actual form controls/events, defaults, material switches, custom gaps, independent sections, quote text, save/fork/restore and reset');

export { render, nodes, text, controls, button, change, states, context, storage };
