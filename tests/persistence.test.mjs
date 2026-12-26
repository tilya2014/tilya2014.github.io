/**
 * tests/persistence.test.mjs
 *
 * Tests for state/persistence.js — localStorage save/load round-trips,
 * including dashboard sheets (type + widgets) surviving a reload, and
 * junk widgets in storage being sanitized away.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

// Minimal localStorage stub, installed before persistence.js is imported.
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};

const { saveWorkbook, loadWorkbook } = await import('../src/state/persistence.js');
const { createWorkbook, addSheet } = await import('../src/core/workbook.js');
const { makeDashboardSheet, addWidget, makeWidget } = await import('../src/core/dashboard.js');

function sampleBook() {
  const book = createWorkbook();
  book.sheets[0].name = 'Data';
  book.sheets[0].cells['0:0'] = { value: 'A1', style: {} };
  const dash = makeDashboardSheet(book, 'Board');
  addWidget(dash, makeWidget('text', { text: 'hello' }));
  addWidget(dash, makeWidget('input', { control: 'q', value: 'typed' }));
  book.sheets.push(dash);
  book.activeId = dash.id;
  return { book, dash };
}

test('saveWorkbook/loadWorkbook round-trips a plain table sheet', () => {
  const book = createWorkbook();
  book.sheets[0].cells['2:3'] = { value: 'x', style: { bold: true } };
  assert.equal(saveWorkbook(book), true);
  const restored = loadWorkbook();
  assert.equal(restored.sheets.length, 1);
  assert.equal(restored.sheets[0].cells['2:3'].value, 'x');
  assert.equal(restored.sheets[0].cells['2:3'].style.bold, true);
});

test('dashboards survive a localStorage round-trip with widgets intact', () => {
  const { book, dash } = sampleBook();
  saveWorkbook(book);
  const restored = loadWorkbook();
  assert.equal(restored.sheets.length, 2);
  const rec = restored.sheets.find((s) => s.type === 'dashboard');
  assert.ok(rec, 'dashboard record present');
  assert.equal(rec.name, 'Board');
  assert.equal(rec.widgets.length, 2);
  assert.equal(rec.widgets[0].text, 'hello');
  assert.equal(rec.widgets[1].control, 'q');
  assert.equal(rec.widgets[1].value, 'typed');
  assert.ok(dash.id, 'source ids untouched by saving');
  assert.equal(restored.activeIndex, 1, 'active sheet index preserved');
});

test('junk widgets in storage are sanitized on load', () => {
  const book = createWorkbook();
  const dash = makeDashboardSheet(book, 'Board');
  dash.widgets = [
    { type: 'text', text: 'ok', x: 0, y: 0, w: 4, h: 2 },
    { type: 'bogus' },               // dropped
    'not-an-object',                 // dropped
    { id: 'dup', type: 'text', text: 'a' },
    { id: 'dup', type: 'text', text: 'b' }, // duplicate id — second dropped
  ];
  book.sheets.push(dash);
  saveWorkbook(book);
  // Corrupt the stored payload the way hand-edited storage would.
  const key = 'vue-spreadsheet:workbook:v2';
  const raw = JSON.parse(store.get(key));
  raw.sheets[1].widgets.push({ type: 'chart', x: 999, y: -5, w: 50, h: 50 });
  store.set(key, JSON.stringify(raw));

  const restored = loadWorkbook();
  const rec = restored.sheets.find((s) => s.type === 'dashboard');
  // junk types/non-objects dropped; duplicate id gets a fresh one (kept);
  // out-of-bounds chart clamped into the grid.
  assert.equal(rec.widgets.length, 4);
  assert.equal(rec.widgets[0].text, 'ok');
  assert.equal(rec.widgets[1].id, 'dup');
  assert.notEqual(rec.widgets[2].id, 'dup', 'duplicate id regenerated');
  const chart = rec.widgets[3];
  assert.equal(chart.type, 'chart');
  assert.ok(chart.x >= 0 && chart.x + chart.w <= 12, 'chart clamped horizontally');
  assert.ok(chart.y >= 0, 'chart clamped vertically');
});

test('loadWorkbook returns null when nothing is stored', () => {
  store.clear();
  assert.equal(loadWorkbook(), null);
});

test('legacy v1 single-sheet data migrates into v2', () => {
  store.clear();
  store.set('vue-spreadsheet:workbook:v1', JSON.stringify({
    name: 'Old', rowCount: 2, colCount: 2,
    cells: { '0:0': { value: 'legacy', style: {} } },
  }));
  const restored = loadWorkbook();
  assert.equal(restored.sheets.length, 1);
  assert.equal(restored.sheets[0].name, 'Old');
  assert.equal(restored.sheets[0].cells['0:0'].value, 'legacy');
  assert.equal(store.has('vue-spreadsheet:workbook:v1'), false, 'legacy key removed');
});
