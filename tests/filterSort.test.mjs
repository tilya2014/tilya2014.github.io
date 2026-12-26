/**
 * tests/filterSort.test.mjs
 *
 * Tests for core/filterSort.js — header sort, column values and the
 * hidden-row computation behind filtering.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeSheet } from '../src/core/workbook.js';
import { getCell, setCell } from '../src/core/model.js';
import { compareValues, columnValues, hiddenRowsFor, sortSheetRows } from '../src/core/filterSort.js';

/** Helper: a 4-row sheet (header + 3 data rows) with values in column 0. */
function sheetWith(values, col = 0) {
  const sheet = makeSheet('t', 4, 3);
  setCell(sheet, 0, col, { value: 'hdr', style: {} });
  values.forEach((v, i) => setCell(sheet, i + 1, col, { value: v, style: {} }));
  return sheet;
}

const col0 = (sheet) => [1, 2, 3].map((r) => getCell(sheet, r, 0)?.value ?? '');

test('compareValues: numerics compare numerically, text as text', () => {
  assert.ok(compareValues('9', '10') < 0); // numeric, not lexicographic
  assert.ok(compareValues('10', '9') > 0);
  assert.ok(compareValues('apple', 'banana') < 0);
  assert.equal(compareValues('a', 'a'), 0);
});

test('compareValues: blanks sort last in both directions', () => {
  assert.ok(compareValues('', 'x') > 0);
  assert.ok(compareValues('x', '') < 0);
  assert.ok(compareValues('', '10') > 0); // blank vs number: still last
  assert.equal(compareValues('', ''), 0);
});

test('columnValues: unique values sorted, no blanks when all rows filled', () => {
  const sheet = sheetWith(['b', 'a', 'b']);
  const { values, hasBlanks } = columnValues(sheet, 0);
  assert.deepEqual(values, ['a', 'b']);
  assert.equal(hasBlanks, false);
});

test('columnValues: untouched rows count as blanks', () => {
  const sheet = sheetWith(['b', 'a']); // row 3 left empty
  const { values, hasBlanks } = columnValues(sheet, 0);
  assert.deepEqual(values, ['a', 'b']);
  assert.equal(hasBlanks, true);
});

test('columnValues: header row is never part of the values', () => {
  const sheet = sheetWith(['x', 'y', 'z']);
  const { values } = columnValues(sheet, 0);
  assert.ok(!values.includes('hdr'));
});

test('hiddenRowsFor: no filter hides nothing', () => {
  const sheet = sheetWith(['a', 'b', 'c']);
  assert.equal(hiddenRowsFor(sheet, null).size, 0);
  assert.equal(hiddenRowsFor(sheet, undefined).size, 0);
});

test('hiddenRowsFor: rows outside the allowed values are hidden', () => {
  const sheet = sheetWith(['a', 'b', 'c']);
  const hidden = hiddenRowsFor(sheet, { col: 0, values: ['a', 'c'] });
  assert.deepEqual([...hidden], [2]); // row 1 holds "b"
});

test('hiddenRowsFor: blanks are hidden unless "" is allowed', () => {
  const sheet = sheetWith(['a', '', '']);
  assert.deepEqual([...hiddenRowsFor(sheet, { col: 0, values: ['a'] })], [2, 3]);
  assert.deepEqual([...hiddenRowsFor(sheet, { col: 0, values: ['a', ''] })], []);
});

test('sortSheetRows asc: header stays, blanks last', () => {
  const sheet = sheetWith(['banana', '', 'apple']);
  sortSheetRows(sheet, 0, 'asc');
  assert.deepEqual(col0(sheet), ['apple', 'banana', '']);
  assert.equal(getCell(sheet, 0, 0).value, 'hdr'); // header never moves
});

test('sortSheetRows desc: blanks still last', () => {
  const sheet = sheetWith(['banana', '', 'apple']);
  sortSheetRows(sheet, 0, 'desc');
  assert.deepEqual(col0(sheet), ['banana', 'apple', '']);
});

test('sortSheetRows: numbers sort numerically', () => {
  const sheet = sheetWith(['10', '9', '100']);
  sortSheetRows(sheet, 0, 'asc');
  assert.deepEqual(col0(sheet), ['9', '10', '100']);
});

test('sortSheetRows: other columns and styles travel with their row', () => {
  const sheet = makeSheet('t', 3, 2);
  setCell(sheet, 1, 0, { value: 'b', style: { bold: true } });
  setCell(sheet, 1, 1, { value: 'rowB', style: {} });
  setCell(sheet, 2, 0, { value: 'a', style: {} });
  setCell(sheet, 2, 1, { value: 'rowA', style: { italic: true } });
  sortSheetRows(sheet, 0, 'asc');
  assert.equal(getCell(sheet, 1, 0).value, 'a');
  assert.equal(getCell(sheet, 2, 0).value, 'b');
  assert.equal(getCell(sheet, 1, 1).value, 'rowA');
  assert.equal(getCell(sheet, 1, 1).style.italic, true);
  assert.equal(getCell(sheet, 2, 1).value, 'rowB');
  assert.equal(getCell(sheet, 2, 0).style.bold, true);
});

test('sortSheetRows: custom row heights travel with their rows', () => {
  const sheet = sheetWith(['b', 'a']);
  sheet.rowHeights = [];
  sheet.rowHeights[2] = 50; // the "a" row (index 2) is tall
  sortSheetRows(sheet, 0, 'asc');
  assert.equal(sheet.rowHeights[1], 50); // ...and moved to row 1
  assert.equal(sheet.rowHeights[2], undefined);
});

test('sortSheetRows: no cell is lost or duplicated', () => {
  const sheet = makeSheet('t', 30, 3);
  for (let r = 1; r < 30; r++) {
    setCell(sheet, r, 0, { value: String((r * 7) % 29), style: {} });
  }
  const before = Object.keys(sheet.cells).length;
  sortSheetRows(sheet, 0, 'asc');
  sortSheetRows(sheet, 0, 'desc');
  assert.equal(Object.keys(sheet.cells).length, before);
});
