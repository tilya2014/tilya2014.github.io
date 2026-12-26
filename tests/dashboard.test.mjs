/**
 * tests/dashboard.test.mjs
 *
 * Tests for core/dashboard.js — dashboard sheets, widgets, layout
 * clamping, control values, binding resolution, and .vwb round-trips.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DASH_COLS, WIDGET_TYPES, INPUT_TYPES, isDashboard, defaultWidget, makeWidget,
  makeDashboardSheet, clampWidget, sanitizeWidgets, addWidget,
  updateWidget, removeWidget, writeControlValue, collectControls,
  resolveBinding, rehydrateSheet, widgetsOverlap, findFreeSpot,
  gridDeltaFromPixels, resolveCellBinding, setBoundCellValue,
} from '../src/core/dashboard.js';
import { createWorkbook, cloneWorkbook } from '../src/core/workbook.js';
import { encodeWorkbook, decodeWorkbook } from '../src/core/workbookFile.js';

function withDataSheet() {
  const book = createWorkbook();
  const data = book.sheets[0];
  data.cells['0:0'] = { value: 'Region', style: {} };
  data.cells['0:1'] = { value: 'Q1', style: {} };
  data.cells['1:0'] = { value: 'North', style: {} };
  data.cells['1:1'] = { value: '120', style: {} };
  data.cells['2:0'] = { value: 'South', style: {} };
  data.cells['2:1'] = { value: '80', style: {} };
  return { book, data };
}

/* --- sheet creation -------------------------------------------------- */

test('makeDashboardSheet creates a dashboard-typed empty sheet', () => {
  const book = createWorkbook();
  const dash = makeDashboardSheet(book, 'Overview');
  assert.equal(dash.type, 'dashboard');
  assert.equal(dash.name, 'Overview');
  assert.deepEqual(dash.widgets, []);
  assert.equal(isDashboard(dash), true);
  assert.equal(isDashboard(book.sheets[0]), false);
});

test('makeDashboardSheet de-duplicates its name against existing sheets', () => {
  const book = createWorkbook();
  const a = makeDashboardSheet(book, 'Dash');
  book.sheets.push(a); // callers push before creating the next sheet
  const b = makeDashboardSheet(book, 'Dash');
  assert.notEqual(a.name, b.name);
});

/* --- widget construction ---------------------------------------------- */

test('makeWidget applies per-type defaults and merges overrides', () => {
  const text = makeWidget('text');
  assert.equal(text.type, 'text');
  assert.equal(typeof text.text, 'string');
  const btn = makeWidget('button', { label: 'Go', script: 'main' });
  assert.equal(btn.label, 'Go');
  assert.equal(btn.script, 'main');
  // Unknown types fall back to text.
  assert.equal(makeWidget('bogus').type, 'text');
});

test('every widget type has defaults and survives sanitize', () => {
  for (const type of WIDGET_TYPES) {
    const w = makeWidget(type);
    const [clean] = sanitizeWidgets([w]);
    assert.equal(clean.type, type);
    for (const key of Object.keys(defaultWidget(type))) {
      assert.ok(key in clean, `${type} lost key ${key}`);
    }
  }
});

/* --- layout clamping ---------------------------------------------------- */

test('clampWidget keeps widgets inside the 12-column grid', () => {
  const w = clampWidget({ id: 'w1', type: 'text', x: 99, y: -5, w: 100, h: 0 });
  assert.ok(w.x + w.w <= DASH_COLS);
  assert.ok(w.x >= 0);
  assert.equal(w.y, 0);
  assert.ok(w.w >= 2);
  assert.ok(w.h >= 1);
});

test('clampWidget replaces non-integer geometry with defaults', () => {
  const w = clampWidget({ id: 'w1', type: 'text', x: 1.5, y: 'a', w: NaN, h: undefined });
  for (const k of ['x', 'y', 'w', 'h']) {
    assert.ok(Number.isInteger(w[k]), `${k} not integer: ${w[k]}`);
  }
});

/* --- list mutations ------------------------------------------------------ */

test('addWidget appends and returns the clamped widget; refuses non-dashboards', () => {
  const { book } = withDataSheet();
  const dash = makeDashboardSheet(book);
  const w = addWidget(dash, { type: 'text', x: 99 });
  assert.ok(w);
  assert.equal(dash.widgets.length, 1);
  assert.equal(addWidget(book.sheets[0], { type: 'text' }), null);
});

test('updateWidget shallow-merges but never changes id or type', () => {
  const { book } = withDataSheet();
  const dash = makeDashboardSheet(book);
  const w = addWidget(dash, makeWidget('input', { control: 'q' }));
  const next = updateWidget(dash, w.id, { value: 'abc', type: 'table', id: 'evil' });
  assert.equal(next.value, 'abc');
  assert.equal(next.type, 'input');
  assert.equal(next.id, w.id);
  assert.equal(updateWidget(dash, 'missing', {}), null);
});

test('removeWidget removes by id and reports misses', () => {
  const { book } = withDataSheet();
  const dash = makeDashboardSheet(book);
  const w = addWidget(dash, makeWidget('text'));
  assert.equal(removeWidget(dash, w.id), true);
  assert.equal(removeWidget(dash, w.id), false);
  assert.equal(dash.widgets.length, 0);
});

/* --- controls -------------------------------------------------------------- */

test('collectControls lists named input/select/chart controls once each', () => {
  const { book } = withDataSheet();
  const dash = makeDashboardSheet(book);
  addWidget(dash, makeWidget('input', { control: 'q', value: 'a' }));
  addWidget(dash, makeWidget('select', { control: 'q' }));
  addWidget(dash, makeWidget('chart', { control: 'q' }));
  addWidget(dash, makeWidget('input', { control: '' })); // unnamed: ignored
  assert.deepEqual(collectControls(dash), { q: 'a' });
});

test('writeControlValue updates every widget sharing a control name', () => {
  const { book } = withDataSheet();
  const dash = makeDashboardSheet(book);
  addWidget(dash, makeWidget('input', { control: 'q' }));
  addWidget(dash, makeWidget('select', { control: 'q' }));
  addWidget(dash, makeWidget('text'));
  assert.equal(writeControlValue(dash, 'q', 'hello'), 2);
  assert.deepEqual(collectControls(dash), { q: 'hello' });
  assert.equal(writeControlValue(dash, '', 'x'), 0);
});

/* --- binding resolution ---------------------------------------------------- */

test('resolveBinding splits headers from rows using the first row', () => {
  const { book, data } = withDataSheet();
  const out = resolveBinding({ sheet: data.name, range: 'A1:B3' }, book.sheets);
  assert.deepEqual(out, {
    headers: ['Region', 'Q1'],
    rows: [['North', '120'], ['South', '80']],
  });
});

test('resolveBinding returns null for bad bindings, clamps ranges', () => {
  const { book, data } = withDataSheet();
  assert.equal(resolveBinding({ sheet: '', range: '' }, book.sheets), null);
  assert.equal(resolveBinding({ sheet: 'Nope', range: 'A1:B2' }, book.sheets), null);
  assert.equal(resolveBinding({ sheet: data.name, range: 'junk' }, book.sheets), null);
  // Range beyond the sheet's bounds is clamped, not fatal.
  data.rowCount = 3;
  const out = resolveBinding({ sheet: data.name, range: 'A1:B99' }, book.sheets);
  assert.equal(out.rows.length, 2);
});

/* --- sanitizing -------------------------------------------------------------- */

test('sanitizeWidgets drops junk, unknown types, and duplicate ids', () => {
  const cleaned = sanitizeWidgets([
    null, 'nope', 42,
    { type: 'nonsense' },
    { type: 'text', id: 'dup', text: 'a' },
    { type: 'text', id: 'dup', text: 'b' },
    { type: 'button' },
  ]);
  assert.equal(cleaned.length, 3);
  assert.equal(cleaned[0].id, 'dup');
  assert.notEqual(cleaned[1].id, 'dup'); // second dup gets a fresh id
  assert.equal(cleaned[2].type, 'button');
  assert.deepEqual(sanitizeWidgets('not-an-array'), []);
});

test('sanitizeWidgets normalizes malformed bindings and options', () => {
  const [table, select] = sanitizeWidgets([
    { type: 'table', binding: 'A1:B2' },
    { type: 'select', options: 'not-array' },
  ]);
  assert.deepEqual(table.binding, { sheet: '', range: '' });
  assert.deepEqual(select.options, []);
});

test('input widget carries an inputType, normalized when invalid', () => {
  assert.equal(defaultWidget('input').inputType, 'text');
  const [kept, fixed, filled] = sanitizeWidgets([
    { type: 'input', inputType: 'number' },
    { type: 'input', inputType: 'bogus' },
    { type: 'input', control: 'c' },
  ]);
  assert.equal(kept.inputType, 'number');
  assert.equal(fixed.inputType, 'text');
  assert.equal(filled.inputType, 'text');
  assert.ok(INPUT_TYPES.includes(kept.inputType));
});

/* --- persistence --------------------------------------------------------------- */

test('dashboards round-trip through encodeWorkbook/decodeWorkbook', () => {
  const { book } = withDataSheet();
  const dash = makeDashboardSheet(book, 'Sales');
  book.sheets.push(dash);
  const dataName = book.sheets[0].name;
  addWidget(dash, { ...makeWidget('table'), binding: { sheet: dataName, range: 'A1:B3' } });
  addWidget(dash, makeWidget('input', { control: 'q', value: 'v' }));

  const bytes = encodeWorkbook(book, null);
  const restored = decodeWorkbook(bytes).workbook;
  const sheets = restored.sheets.filter((s) => s.type === 'dashboard');
  assert.equal(sheets.length, 1);
  assert.equal(sheets[0].name, 'Sales');
  assert.equal(sheets[0].widgets.length, 2);
  assert.deepEqual(sheets[0].widgets[0].binding, { sheet: dataName, range: 'A1:B3' });
  assert.equal(sheets[0].widgets[1].control, 'q');
  assert.equal(sheets[0].widgets[1].value, 'v');
});

test('rehydrateSheet rebuilds table records with fresh ids and data', () => {
  const rec = {
    name: 'Table', rowCount: 3, colCount: 2,
    cells: { '1:0': { value: 'x', style: {} } },
    colWidths: [80], rowHeights: [30],
  };
  const s = rehydrateSheet(rec);
  assert.equal(s.name, 'Table');
  assert.equal(s.rowCount, 3);
  assert.equal(s.cells['1:0'].value, 'x');
  assert.deepEqual(s.colWidths, [80]);
  assert.equal(s.type, undefined);
  assert.ok(s.id);
});

test('rehydrateSheet keeps dashboards dashboards and sanitizes widgets', () => {
  const rec = {
    name: 'Board', rowCount: 1, colCount: 1,
    cells: {}, type: 'dashboard',
    widgets: [
      { id: 'a', type: 'text', text: 'hi', x: 0, y: 0, w: 6, h: 2 },
      { type: 'notatype' }, // junk — dropped
    ],
  };
  const s = rehydrateSheet(rec);
  assert.equal(s.type, 'dashboard');
  assert.equal(s.widgets.length, 1);
  assert.equal(s.widgets[0].text, 'hi');
  assert.equal(s.widgets[0].id, 'a');
});

test('rehydrateSheet falls back for junk names and dimensions', () => {
  const s = rehydrateSheet({ name: '  ', rowCount: -5, colCount: 'x', cells: null });
  assert.equal(s.name, 'Sheet');
  assert.equal(s.rowCount, 50);
  assert.equal(s.colCount, 26);
  assert.deepEqual(s.cells, {});
});

test('decoded .vwb records rehydrate back into live dashboards (store path)', () => {
  const { book } = withDataSheet();
  const dash = makeDashboardSheet(book, 'Store Path');
  addWidget(dash, makeWidget('input', { control: 'q', value: 'kept' }));
  book.sheets.push(dash);

  // Exactly what the store does: encode -> decode -> rehydrateSheet.
  const restored = decodeWorkbook(encodeWorkbook(book, null)).workbook;
  const rec = restored.sheets.find((s) => s.name === 'Store Path');
  const live = rehydrateSheet(rec);
  assert.equal(live.type, 'dashboard');
  assert.equal(live.widgets.length, 1);
  assert.equal(live.widgets[0].control, 'q');
  assert.equal(live.widgets[0].value, 'kept');
  assert.ok(live.id); // fresh id, not the decoded one
});

/* --- builder layout helpers ------------------------------------------ */

test('widgetsOverlap detects intersecting and edge-touching rects', () => {
  const a = { x: 0, y: 0, w: 4, h: 4 };
  assert.ok(widgetsOverlap(a, { x: 2, y: 2, w: 4, h: 4 }), 'intersects');
  assert.ok(widgetsOverlap(a, { x: 0, y: 3, w: 2, h: 2 }), 'partially inside');
  assert.ok(!widgetsOverlap(a, { x: 4, y: 0, w: 2, h: 2 }), 'edge-touching is not overlap');
  assert.ok(!widgetsOverlap(a, { x: 0, y: 4, w: 2, h: 2 }), 'stacked below is not overlap');
  assert.ok(!widgetsOverlap(a, { x: 10, y: 10, w: 2, h: 2 }), 'far away is not overlap');
});

test('findFreeSpot finds the first gap on an empty sheet', () => {
  const { book } = withDataSheet();
  const dash = makeDashboardSheet(book, 'Free');
  book.sheets.push(dash);
  assert.deepEqual(findFreeSpot(dash, 6, 4), { x: 0, y: 0 });
});

test('findFreeSpot fits beside a widget on the same row', () => {
  const { book } = withDataSheet();
  const dash = makeDashboardSheet(book, 'Beside');
  book.sheets.push(dash);
  addWidget(dash, makeWidget('text', { x: 0, y: 0, w: 6, h: 4 }));
  // Occupies columns 0–5, rows 0–3: a 6-wide widget fits beside it…
  assert.deepEqual(findFreeSpot(dash, 6, 2), { x: 6, y: 0 });
  assert.deepEqual(findFreeSpot(dash, 6, 4), { x: 6, y: 0 });
  // …but a full-width widget must drop below all content.
  assert.deepEqual(findFreeSpot(dash, 12, 2), { x: 0, y: 4 });
});

test('findFreeSpot never returns an overlapping position', () => {
  const { book } = withDataSheet();
  const dash = makeDashboardSheet(book, 'Dense');
  book.sheets.push(dash);
  // Sprinkle widgets across the grid.
  addWidget(dash, makeWidget('text', { x: 0, y: 0, w: 5, h: 3 }));
  addWidget(dash, makeWidget('chart', { x: 5, y: 0, w: 7, h: 3 }));
  addWidget(dash, makeWidget('table', { x: 0, y: 3, w: 12, h: 5 }));
  addWidget(dash, makeWidget('input', { x: 2, y: 12, w: 3, h: 2 }));
  for (const [w, h] of [[2, 2], [4, 3], [12, 2], [6, 6]]) {
    const spot = findFreeSpot(dash, w, h);
    for (const o of dash.widgets) {
      assert.ok(!widgetsOverlap({ ...spot, w, h }, o),
        `no overlap for ${w}x${h} at ${JSON.stringify(spot)}`);
    }
  }
});

test('gridDeltaFromPixels snaps pixel deltas to grid units', () => {
  assert.deepEqual(gridDeltaFromPixels(120, 72, 60, 36), { dx: 2, dy: 2 });
  // rounds to nearest unit
  assert.deepEqual(gridDeltaFromPixels(95, 10, 60, 36), { dx: 2, dy: 0 });
  // negative deltas work symmetrically
  assert.deepEqual(gridDeltaFromPixels(-120, -72, 60, 36), { dx: -2, dy: -2 });
  // zero/invalid units never produce NaN
  assert.deepEqual(gridDeltaFromPixels(10, 10, 0, 0), { dx: 0, dy: 0 });
});

test('cloneWorkbook preserves dashboard sheets and their widgets', () => {
  const { book } = withDataSheet();
  const dash = makeDashboardSheet(book, 'Clone Me');
  addWidget(dash, makeWidget('text', { text: 'hi' }));
  book.sheets.push(dash);
  const copy = cloneWorkbook(book);
  const copyDash = copy.sheets.find((s) => s.name === 'Clone Me');
  assert.equal(copyDash.type, 'dashboard');
  assert.equal(copyDash.widgets.length, 1);
  assert.equal(copyDash.widgets[0].text, 'hi');
  assert.equal(copyDash.widgets[0].id, dash.widgets[0].id);
});

/* --- unique widget ids (regression: two widgets selected at once) ------- */

test('sanitizeWidgets regenerates duplicate ids without re-colliding', () => {
  const list = [
    { type: 'text', id: 'w1', text: 'a' },
    { type: 'text', id: 'w1', text: 'b' },
    { type: 'text', id: 'w1', text: 'c' },
    { type: 'text', id: 'custom-9', text: 'd' },
  ];
  const out = sanitizeWidgets(list);
  assert.equal(out.length, 4);
  const ids = out.map((w) => w.id);
  assert.equal(new Set(ids).size, 4, 'all ids unique');
  assert.equal(ids[0], 'w1', 'first occurrence of a duplicate is kept');
  assert.equal(ids[3], 'custom-9');
});

test('sanitizeWidgets seeds the counter from loaded ids so new ids never clash', () => {
  // Simulates a page reload: saved widgets keep w1…w5, the module counter
  // is low again. A missing/duplicate id must be regenerated above w5.
  const list = [];
  for (let i = 1; i <= 5; i++) list.push({ type: 'text', id: `w${i}`, text: `t${i}` });
  list.push({ type: 'text', text: 'no id' }); // needs a fresh id
  const out = sanitizeWidgets(list);
  assert.equal(out.length, 6);
  const ids = out.map((w) => w.id);
  assert.equal(new Set(ids).size, 6, 'ids stay unique after reload-style load');
  const fresh = out[5].id;
  assert.ok(!ids.slice(0, 5).includes(fresh), 'fresh id does not collide with saved ones');
  assert.match(fresh, /^w\d+$/);
});

test('addWidget replaces a colliding id instead of appending a duplicate', () => {
  const { book } = withDataSheet();
  const dash = makeDashboardSheet(book);
  const a = addWidget(dash, { type: 'text', id: 'w7', text: 'a' });
  // Caller passes an id that already exists on the sheet (stale counter).
  const b = addWidget(dash, { type: 'text', id: 'w7', text: 'b' });
  assert.notEqual(a.id, b.id);
  assert.equal(new Set(dash.widgets.map((w) => w.id)).size, 2);
  // And a widget without an id gets a unique one too.
  const c = addWidget(dash, { type: 'text', text: 'c' });
  assert.equal(new Set(dash.widgets.map((w) => w.id)).size, 3);
});

/* --- bidirectional cell binding for input/select -------------------- */

test('input and select widgets default to an empty cell binding', () => {
  assert.deepEqual(defaultWidget('input').binding, { sheet: '', range: '' });
  assert.deepEqual(defaultWidget('select').binding, { sheet: '', range: '' });
});

test('resolveCellBinding resolves a single cell and reads its value', () => {
  const { book, data } = withDataSheet();
  const b = resolveCellBinding({ sheet: data.name, range: 'B2' }, book.sheets);
  assert.ok(b);
  assert.equal(b.row, 1);
  assert.equal(b.col, 1);
  assert.equal(b.value, '120');
  // Empty but existing cell → empty string value.
  assert.equal(resolveCellBinding({ sheet: data.name, range: 'Z99' }, book.sheets).value, '');
});

test('resolveCellBinding rejects junk: no sheet, multi-cell ranges, bad refs', () => {
  const { book, data } = withDataSheet();
  assert.equal(resolveCellBinding(null, book.sheets), null);
  assert.equal(resolveCellBinding({}, book.sheets), null);
  assert.equal(resolveCellBinding({ sheet: data.name, range: '' }, book.sheets), null);
  assert.equal(resolveCellBinding({ sheet: 'Nope', range: 'A1' }, book.sheets), null);
  // Multi-cell range is ambiguous for a scalar control.
  assert.equal(resolveCellBinding({ sheet: data.name, range: 'A1:B2' }, book.sheets), null);
  assert.equal(resolveCellBinding({ sheet: data.name, range: 'not-a-ref' }, book.sheets), null);
});

test('setBoundCellValue writes the cell and grows the sheet when needed', () => {
  const { book, data } = withDataSheet();
  assert.equal(setBoundCellValue({ sheet: data.name, range: 'B2' }, 'edited', book.sheets), true);
  assert.equal(data.cells['1:1'].value, 'edited');
  // Far outside the current grid → dimensions grow, cell created.
  assert.equal(setBoundCellValue({ sheet: data.name, range: 'H12' }, 'x', book.sheets), true);
  assert.ok(data.rowCount >= 12 && data.colCount >= 8);
  assert.equal(data.cells['11:7'].value, 'x');
  // Invalid binding → no throw, false.
  assert.equal(setBoundCellValue({ sheet: 'Nope', range: 'A1' }, 'y', book.sheets), false);
});

test('collectControls reports the live bound-cell value when sheets given', () => {
  const { book, data } = withDataSheet();
  const dash = makeDashboardSheet(book, 'Dash');
  dash.widgets.push({
    id: 'w1', type: 'input', label: '', control: 'name', placeholder: '',
    value: 'stale', binding: { sheet: data.name, range: 'A2' },
  });
  // Without sheets: stored widget value.
  assert.equal(collectControls(dash).name, 'stale');
  // With sheets: the live cell wins.
  assert.equal(collectControls(dash, book.sheets).name, 'North');
  // Broken binding falls back to the stored value.
  dash.widgets[0].binding.sheet = 'Missing';
  assert.equal(collectControls(dash, book.sheets).name, 'stale');
});

test('writeControlValue with sheets also writes every bound cell', () => {
  const { book, data } = withDataSheet();
  const dash = makeDashboardSheet(book, 'Dash');
  dash.widgets.push({
    id: 'w1', type: 'select', label: '', control: 'region', options: [],
    value: '', binding: { sheet: data.name, range: 'A2' },
  });
  dash.widgets.push({
    id: 'w2', type: 'input', label: '', control: 'region', placeholder: '',
    value: '', binding: { sheet: data.name, range: 'A3' },
  });
  assert.equal(writeControlValue(dash, 'region', 'South', book.sheets), 2);
  assert.equal(dash.widgets[0].value, 'South');
  assert.equal(dash.widgets[1].value, 'South');
  assert.equal(data.cells['1:0'].value, 'South');
  assert.equal(data.cells['2:0'].value, 'South');
});

/* --- checkbox widget -------------------------------------------------- */

test('checkbox widget is a known type with true/false value defaults', () => {
  assert.ok(WIDGET_TYPES.includes('checkbox'));
  const d = defaultWidget('checkbox');
  assert.equal(d.checkedValue, 'true');
  assert.equal(d.uncheckedValue, 'false');
  assert.deepEqual(d.binding, { sheet: '', range: '' });
});

test('checkbox controls flow through collectControls / writeControlValue', () => {
  const dash = makeDashboardSheet(createWorkbook(), 'Dash');
  dash.widgets.push(makeWidget('checkbox', { control: 'agree' }));
  assert.deepEqual(collectControls(dash), { agree: '' });
  assert.equal(writeControlValue(dash, 'agree', 'true'), 1);
  assert.equal(collectControls(dash).agree, 'true');
});

test('writeControlValue syncs checkbox bindings to their cells', () => {
  const { book, data } = withDataSheet();
  const dash = makeDashboardSheet(book, 'Dash');
  dash.widgets.push(makeWidget('checkbox', {
    control: 'active', binding: { sheet: data.name, range: 'C5' },
  }));
  assert.equal(writeControlValue(dash, 'active', 'true', book.sheets), 1);
  assert.equal(data.cells['4:2'].value, 'true');
  // Live cell wins over the stored widget value.
  data.cells['4:2'].value = 'false';
  assert.equal(collectControls(dash, book.sheets).active, 'false');
});

test('sanitizeWidgets keeps checkbox config and drops junk', () => {
  const widgets = sanitizeWidgets([{
    id: 'w1', type: 'checkbox', label: 'OK', control: 'ok',
    checkedValue: 'yes', uncheckedValue: 'no', junk: 1,
    binding: { sheet: 'Data1', range: 'D4' },
  }]);
  assert.equal(widgets[0].checkedValue, 'yes');
  assert.equal(widgets[0].uncheckedValue, 'no');
  assert.deepEqual(widgets[0].binding, { sheet: 'Data1', range: 'D4' });
  // Missing values fall back to the defaults, not undefined.
  const fresh = sanitizeWidgets([{ id: 'w2', type: 'checkbox' }]);
  assert.equal(fresh[0].checkedValue, 'true');
  assert.equal(fresh[0].uncheckedValue, 'false');
});

test('cell binding survives sanitizeWidgets normalization', () => {
  const widgets = sanitizeWidgets([{
    id: 'w1', type: 'input', control: 'q', value: 'v',
    binding: { sheet: 'Data1', range: 'C3' }, junk: 1,
  }]);
  assert.deepEqual(widgets[0].binding, { sheet: 'Data1', range: 'C3' });
});
