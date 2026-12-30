import assert from 'node:assert/strict';
import { render, nodes, text, controls, button, change, states, context, storage } from './picket-gap-form.test.mjs';

let tree = render();
assert.match(text(tree), /Метраж указан с учётом ворот и калиток/);
assert.doesNotMatch(text(tree), /Изменить цену|Подбор под итог/);
for (const name of ['Своя цена забора за метр','Своя цена распашных ворот','Своя цена калитки','Своя стоимость доставки']) {
  const input = controls(tree, name)[0];
  assert.ok(input, name);
  assert.equal(input.props.value, '');
  assert.ok(!input.props.disabled);
}
change(controls(tree, 'Материал')[0], 'picket_single');
tree = render();
assert.equal(controls(tree, 'Высота, м')[0].props.value, '2');
change(controls(tree, 'Высота, м')[0], '1.8');
tree = render();
change(controls(tree, 'Материал')[0], 'mesh3d');
tree = render();
assert.equal(controls(tree, 'Высота, м')[0].props.value, '1.7');
assert.match(text(tree), /Высота 1,8 м недоступна.*Выбрано 1,7 м/);
change(controls(tree, 'Высота, м')[0], '2');
tree = render();
assert.doesNotMatch(text(tree), /Высота 1,8 м недоступна/);
change(controls(tree, 'Материал')[0], 'profile_one');
tree = render();
assert.equal(controls(tree, 'Высота, м')[0].props.value, '2');
const beforeBlank = storage.get('fence-estimate-library-v1');
change(controls(tree, 'Длина, м')[0], '');
tree = render();
controls(tree, 'Длина, м')[0].props.onBlur();
tree = render();
assert.equal(controls(tree, 'Длина, м')[0].props.value, '');
nodes(tree).find(node => node.type === 'form').props.onSubmit({ preventDefault() {} });
tree = render();
assert.match(text(tree), /Укажите длину каждого участка/);
assert.equal(storage.get('fence-estimate-library-v1'), beforeBlank);
change(controls(tree, 'Длина, м')[0], 22);
change(controls(tree, 'Своя цена забора за метр')[0], 2100);
change(controls(tree, 'Желаемый итог всей сметы')[0], 100000);
tree = render();
assert.ok(!controls(tree, 'Своя цена забора за метр')[0].props.disabled);
assert.equal(states[0].fencePrice, 2100);
assert.doesNotMatch(text(tree), /Изменить цену|Подбор под итог/);
change(controls(tree, 'Желаемый итог всей сметы')[0], 0);
tree = render();
assert.equal(controls(tree, 'Своя цена забора за метр')[0].props.value, '2100');
change(controls(tree, 'Материал')[0], 'picket_double_single');
change(controls(tree, 'Своя цена забора за метр')[0], 0);
tree = render();
assert.equal(controls(tree, 'Своя цена забора за метр')[0].props.value, '0');
change(controls(tree, 'Материал')[0], 'profile_one');
change(controls(tree, 'Желаемый итог всей сметы')[0], 100000);
tree = render();
nodes(tree).find(node => node.type === 'form').props.onSubmit({ preventDefault() {} });
tree = render();
assert.match(text(tree), /Общий метраж: 22 м, с учётом ворот и калиток/);
assert.equal(nodes(tree).some(node => node.props.className === 'mobile-estimate'), false);
const table = nodes(tree).find(node => node.props.className === 'estimate-table');
assert.ok(table);
const rows = nodes(table).filter(node => node.props.className === 'estimate-row');
assert.equal(rows.length, 5);
const amounts = rows.map(row => row.props.children.slice(2).map(cell => Number(text(cell).replace(/[^0-9]/g, ''))));
assert.deepEqual(amounts.slice(0,2), [[20,2909,58180],[2,2910,5820]]);
for (const [qty, price, sum] of amounts) assert.equal(qty * price, sum);
assert.equal(amounts.reduce((sum,row) => sum + row[2], 0), 100000);

// Test the real image-generation path with a recording canvas, not user data.
const drawing = [];
let downloaded = false;
const context2d = new Proxy({ measureText: value => ({ width: String(value).length * 10 }), fillText: (...args) => drawing.push(args) }, { get: (target, key) => key in target ? target[key] : () => {} });
const canvas = { getContext: () => context2d, toDataURL: () => 'data:image/png;base64,AA==' };
Object.assign(context, {
  File, atob, navigator: {}, URL: { createObjectURL: () => 'blob:test', revokeObjectURL() {} },
  document: { createElement: tag => tag === 'canvas' ? canvas : { click() { downloaded = true; } } },
});
context.window.setTimeout = callback => callback();
button(tree, 'Поделиться сметой').props.onClick();
assert.equal(downloaded, true);
const caption = drawing.find(([label]) => label === 'Общий метраж: 22 м, с учётом ворот и калиток.');
assert.ok(caption);
assert.equal(caption[2], 178);
assert.ok(caption[2] < drawing.find(([label]) => label === 'Работы и материалы')[2]);
assert.ok(drawing.some(([label]) => String(label).includes('пластиковые заглушки')));
for (const value of ['58 180 руб.', '5 820 руб.', '100 000 руб.']) assert.ok(drawing.some(([label]) => String(label).replace(/\s/g, ' ') === value));
console.log('PASS: preserved heights, explicit fallback, price priorities, visible editable price fields, original table and image export with inclusive length header');
