/**
 * tests/model.test.mjs
 *
 * Tests for core/model.js — sparse cell map and structural operations.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createSheet, cellKey, getCell, setCell, removeCell, cloneCell,
  insertRowsAt, deleteRows, insertColsAt, deleteCols, cloneRows, cloneCols,
  swapRows, swapCols, rotateRows, rotateCols,
  colWidth, rowHeight, setColWidth, setRowHeight,
  DEFAULT_COL_WIDTH, DEFAULT_ROW_HEIGHT,
  MIN_COL_WIDTH, MAX_COL_WIDTH, MIN_ROW_HEIGHT, MAX_ROW_HEIGHT,
} from '../src/core/model.js';

test('cloneRows duplicates the selected rows below, styles included', () => {
  const sheet = createSheet(10, 4);
  setCell(sheet, 1, 0, { value: 'a', style: { bold: true } });
  setCell(sheet, 2, 2, { value: 'c', style: {} });
  const count = cloneRows(sheet, 1, 2);
  assert.equal(count, 2);
  assert.equal(sheet.rowCount, 12);
  // clones land directly below the source rows
  assert.deepEqual(getCell(sheet, 3, 0), { value: 'a', style: { bold: true } });
  assert.deepEqual(getCell(sheet, 4, 2), { value: 'c', style: {} });
  // empty source rows clone to nothing (no stray cells)
  assert.equal(getCell(sheet, 3, 2), null);
  assert.equal(getCell(sheet, 4, 0), null);
  // sources are untouched
  assert.equal(getCell(sheet, 1, 0).value, 'a');
  assert.equal(getCell(sheet, 2, 2).value, 'c');
});

test('cloneRows on an invalid range clones nothing', () => {
  const sheet = createSheet(10, 4);
  assert.equal(cloneRows(sheet, 5, 4), 0);
  assert.equal(sheet.rowCount, 10);
});

test('cloneCols duplicates the selected columns to their left, styles included', () => {
  const sheet = createSheet(10, 4);
  setCell(sheet, 1, 1, { value: 'b', style: { bold: true } });
  setCell(sheet, 2, 2, { value: 'c', style: {} });
  const count = cloneCols(sheet, 1, 2);
  assert.equal(count, 2);
  assert.equal(sheet.colCount, 6);
  // sources shifted right by 2; clones land directly left of them
  assert.equal(getCell(sheet, 1, 3).value, 'b');
  assert.equal(getCell(sheet, 2, 4).value, 'c');
  assert.deepEqual(getCell(sheet, 1, 1), { value: 'b', style: { bold: true } });
  assert.deepEqual(getCell(sheet, 2, 2), { value: 'c', style: {} });
  // empty source columns clone to nothing (no stray cells)
  assert.equal(getCell(sheet, 1, 2), null);
  assert.equal(getCell(sheet, 2, 1), null);
  // untouched columns stay put
  assert.equal(getCell(sheet, 0, 0), null);
});

test('cloneCols on an invalid range clones nothing', () => {
  const sheet = createSheet(10, 4);
  assert.equal(cloneCols(sheet, 3, 2), 0);
  assert.equal(sheet.colCount, 4);
});

test('swapRows exchanges two equal-height bands, values and styles', () => {
  const sheet = createSheet(6, 3);
  setCell(sheet, 1, 0, { value: 'a', style: { bold: true } });
  setCell(sheet, 2, 2, { value: 'c', style: {} });
  setCell(sheet, 3, 1, { value: 'd', style: {} });
  const count = swapRows(sheet, 1, 2, 3, 4);
  assert.equal(count, 2);
  assert.equal(sheet.rowCount, 6); // swapping never resizes the grid
  // band 1-2 exchanged places with band 3-4
  assert.deepEqual(getCell(sheet, 3, 0), { value: 'a', style: { bold: true } });
  assert.deepEqual(getCell(sheet, 4, 2), { value: 'c', style: {} });
  assert.deepEqual(getCell(sheet, 1, 1), { value: 'd', style: {} });
  // old positions are cleared
  assert.equal(getCell(sheet, 1, 0), null);
  assert.equal(getCell(sheet, 2, 2), null);
  assert.equal(getCell(sheet, 3, 1), null);
  // untouched rows stay put
  assert.equal(getCell(sheet, 0, 0), null);
  assert.equal(getCell(sheet, 5, 0), null);
});

test('swapRows on a single row swaps just that pair', () => {
  const sheet = createSheet(4, 2);
  setCell(sheet, 0, 1, { value: 'top', style: {} });
  setCell(sheet, 1, 0, { value: 'mid', style: { italic: true } });
  swapRows(sheet, 0, 0, 1, 1);
  assert.equal(getCell(sheet, 1, 1).value, 'top');
  assert.deepEqual(getCell(sheet, 0, 0), { value: 'mid', style: { italic: true } });
  assert.equal(getCell(sheet, 0, 1), null);
  assert.equal(getCell(sheet, 1, 0), null);
});

test('swapCols exchanges two equal-width bands; mismatched bands are no-ops', () => {
  const sheet = createSheet(5, 6);
  setCell(sheet, 1, 1, { value: 'b', style: { bold: true } });
  setCell(sheet, 2, 2, { value: 'c', style: {} });
  const count = swapCols(sheet, 1, 2, 3, 4);
  assert.equal(count, 2);
  assert.equal(sheet.colCount, 6);
  assert.deepEqual(getCell(sheet, 1, 3), { value: 'b', style: { bold: true } });
  assert.equal(getCell(sheet, 2, 4).value, 'c');
  assert.equal(getCell(sheet, 1, 1), null);
  assert.equal(getCell(sheet, 2, 2), null);
  // mismatched band sizes do nothing
  assert.equal(swapCols(sheet, 0, 1, 2, 2), 0);
  assert.equal(swapRows(sheet, 0, 1, 2, 2), 0);
  assert.equal(getCell(sheet, 1, 1), null); // still empty — nothing moved
});

test('rotateRows moves a band up by one row, wrapping the top row to the bottom', () => {
  const sheet = createSheet(6, 3);
  setCell(sheet, 1, 0, { value: 'r1', style: { bold: true } });
  setCell(sheet, 2, 1, { value: 'r2', style: {} });
  setCell(sheet, 3, 2, { value: 'r3', style: {} });
  setCell(sheet, 0, 0, { value: 'r0', style: {} }); // wraps around
  assert.equal(rotateRows(sheet, 1, 3, -1), true);
  assert.equal(sheet.rowCount, 6); // rotation never resizes the grid
  // band 1-3 shifted up one: r1@0, r2@1, r3@2; r0 wrapped to row 3
  assert.deepEqual(getCell(sheet, 0, 0), { value: 'r1', style: { bold: true } });
  assert.equal(getCell(sheet, 1, 1).value, 'r2');
  assert.equal(getCell(sheet, 2, 2).value, 'r3');
  assert.deepEqual(getCell(sheet, 3, 0), { value: 'r0', style: {} });
  // untouched rows stay put
  assert.equal(getCell(sheet, 5, 0), null);
  // invalid band / direction do nothing
  assert.equal(rotateRows(sheet, 2, 1, -1), false);
  assert.equal(rotateRows(sheet, 1, 2, 0), false);
});

test('rotateRows moves a band down by one row, wrapping the bottom row to the top', () => {
  const sheet = createSheet(6, 2);
  setCell(sheet, 1, 0, { value: 'r1', style: {} });
  setCell(sheet, 2, 0, { value: 'r2', style: {} });
  setCell(sheet, 3, 1, { value: 'r3', style: { italic: true } });
  assert.equal(rotateRows(sheet, 1, 2, 1), true);
  // band 1-2 shifted down one: r1@2, r2@3; r3 (the blocker) wrapped to row 1
  assert.deepEqual(getCell(sheet, 1, 1), { value: 'r3', style: { italic: true } });
  assert.equal(getCell(sheet, 2, 0).value, 'r1');
  assert.equal(getCell(sheet, 3, 0).value, 'r2');
  assert.equal(getCell(sheet, 1, 0), null); // old positions cleared
  // at the bottom edge the wrap row falls off the grid -> no-op
  assert.equal(rotateRows(sheet, 5, 5, 1), false);
  assert.equal(rotateRows(sheet, 0, 0, -1), false); // top edge
});

test('rotateRows carries custom row heights with their row', () => {
  const sheet = createSheet(6, 2);
  setRowHeight(sheet, 1, 60);
  setRowHeight(sheet, 3, 90);
  rotateRows(sheet, 1, 3, -1); // band 1-3 up: 60 moves to row 0, 90 to row 2, wrap (none) to row 3
  assert.equal(rowHeight(sheet, 0), 60);
  assert.equal(rowHeight(sheet, 1), DEFAULT_ROW_HEIGHT); // old row 2 had none
  assert.equal(rowHeight(sheet, 2), 90);
  assert.equal(rowHeight(sheet, 3), DEFAULT_ROW_HEIGHT);
});

test('rotateCols moves a band by one column in each direction, sizes included', () => {
  const sheet = createSheet(4, 6);
  setCell(sheet, 1, 1, { value: 'b', style: { bold: true } });
  setCell(sheet, 1, 2, { value: 'c', style: {} });
  setCell(sheet, 0, 0, { value: 'a', style: {} });
  assert.equal(rotateCols(sheet, 1, 2, -1), true);
  assert.equal(sheet.colCount, 6); // rotation never resizes the grid
  // band 1-2 shifted left one: b@0, c@1; a (the blocker) wrapped to col 2
  assert.deepEqual(getCell(sheet, 1, 0), { value: 'b', style: { bold: true } });
  assert.equal(getCell(sheet, 1, 1).value, 'c');
  assert.deepEqual(getCell(sheet, 0, 2), { value: 'a', style: {} });
  // custom width travels with its column
  setColWidth(sheet, 1, 200); // col 1 currently holds 'c'
  rotateCols(sheet, 1, 3, 1); // shift 1-3 right: the 200-width column moves to col 2
  assert.equal(colWidth(sheet, 2), 200);
  assert.equal(colWidth(sheet, 1), DEFAULT_COL_WIDTH); // old position cleared
  // invalid band / edges are no-ops
  assert.equal(rotateCols(sheet, 2, 1, -1), false);
  assert.equal(rotateCols(sheet, 0, 0, -1), false);
  assert.equal(rotateCols(sheet, 5, 5, 1), false);
});

test('createSheet has sane defaults', () => {
  const sheet = createSheet();
  assert.equal(sheet.rowCount, 50);
  assert.equal(sheet.colCount, 26);
  assert.deepEqual(sheet.cells, {});
  assert.deepEqual(createSheet(3, 4).colCount, 4);
});

test('setCell / getCell / removeCell work through the sparse map', () => {
  const sheet = createSheet(3, 3);
  assert.equal(cellKey(1, 2), '1:2');
  assert.equal(getCell(sheet, 1, 2), null);

  setCell(sheet, 1, 2, { value: 'hello', style: { bold: true } });
  assert.equal(getCell(sheet, 1, 2).value, 'hello');

  removeCell(sheet, 1, 2);
  assert.equal(getCell(sheet, 1, 2), null);
  assert.equal(sheet.cells['1:2'], undefined);
});

test('cloneCell produces an independent copy (or null)', () => {
  assert.equal(cloneCell(null), null);
  const cell = { value: 'x', style: { italic: true } };
  const copy = cloneCell(cell);
  copy.style.italic = false;
  copy.value = 'y';
  assert.equal(cell.style.italic, true);
  assert.equal(cell.value, 'x');
});

test('insertRowsAt shifts rows down and leaves the new row empty', () => {
  const sheet = createSheet(3, 2);
  setCell(sheet, 0, 0, { value: 'a', style: {} });
  setCell(sheet, 2, 0, { value: 'c', style: {} });

  insertRowsAt(sheet, 1);

  assert.equal(sheet.rowCount, 4);
  assert.equal(getCell(sheet, 0, 0).value, 'a');   // above insertion point
  assert.equal(getCell(sheet, 1, 0), null);        // the fresh empty row
  assert.equal(getCell(sheet, 3, 0).value, 'c');   // shifted down
  assert.equal(getCell(sheet, 2, 0), null);
});

test('insertRowsAt supports multi-row insertion at the top', () => {
  const sheet = createSheet(2, 2);
  setCell(sheet, 1, 1, { value: 'last', style: {} });

  insertRowsAt(sheet, 0, 2);

  assert.equal(sheet.rowCount, 4);
  // Original row 1 moved to row 3 (two fresh rows inserted above it).
  assert.equal(getCell(sheet, 3, 1).value, 'last');
  assert.equal(getCell(sheet, 0, 1), null);
  assert.equal(getCell(sheet, 1, 1), null);
  assert.equal(getCell(sheet, 2, 1), null);
});

test('deleteRows shifts rows up, records removed cells and shrinks the grid', () => {
  const sheet = createSheet(3, 2);
  setCell(sheet, 0, 0, { value: 'a', style: {} });
  setCell(sheet, 2, 0, { value: 'c', style: {} });

  const removed = deleteRows(sheet, 0);

  assert.equal(sheet.rowCount, 2);
  assert.deepEqual(removed, [{ index: 0, cells: [{ col: 0, cell: { value: 'a', style: {} } }] }]);
  assert.equal(getCell(sheet, 1, 0).value, 'c'); // shifted up
  assert.equal(getCell(sheet, 0, 0), null);
  assert.equal(getCell(sheet, 2, 0), null);     // stale row cleared
});

test('insertColsAt shifts columns right', () => {
  const sheet = createSheet(1, 3);
  setCell(sheet, 0, 0, { value: 'left', style: {} });
  setCell(sheet, 0, 2, { value: 'right', style: {} });

  insertColsAt(sheet, 1);

  assert.equal(sheet.colCount, 4);
  assert.equal(getCell(sheet, 0, 0).value, 'left');
  assert.equal(getCell(sheet, 0, 1), null);
  assert.equal(getCell(sheet, 0, 3).value, 'right');
});

test('deleteCols shifts columns left and records removed cells', () => {
  const sheet = createSheet(1, 3);
  setCell(sheet, 0, 0, { value: 'left', style: {} });
  setCell(sheet, 0, 1, { value: 'mid', style: {} });
  setCell(sheet, 0, 2, { value: 'right', style: {} });

  const removed = deleteCols(sheet, 0);

  assert.equal(sheet.colCount, 2);
  assert.deepEqual(removed, [{ index: 0, cells: [{ row: 0, cell: { value: 'left', style: {} } }] }]);
  assert.equal(getCell(sheet, 0, 0).value, 'mid');
  assert.equal(getCell(sheet, 0, 1).value, 'right');
});

test('structural ops never alias cells between old and new positions', () => {
  const sheet = createSheet(2, 2);
  setCell(sheet, 0, 0, { value: 'x', style: { bold: true } });

  insertRowsAt(sheet, 0);

  assert.equal(getCell(sheet, 0, 0), null);
  assert.equal(getCell(sheet, 1, 0).value, 'x');
  // The moved cell is a clone, not the same object.
  assert.notEqual(getCell(sheet, 1, 0), sheet.cells['0:0']);
});

test('colWidth/rowHeight default when unset and honor set values', () => {
  const sheet = createSheet(3, 3);
  assert.equal(colWidth(sheet, 0), DEFAULT_COL_WIDTH);
  assert.equal(rowHeight(sheet, 0), DEFAULT_ROW_HEIGHT);

  setColWidth(sheet, 1, 180);
  setRowHeight(sheet, 2, 40);
  assert.equal(colWidth(sheet, 1), 180);
  assert.equal(colWidth(sheet, 0), DEFAULT_COL_WIDTH);
  assert.equal(rowHeight(sheet, 2), 40);
  assert.equal(rowHeight(sheet, 0), DEFAULT_ROW_HEIGHT);
});

test('setColWidth/setRowHeight clamp to min/max and round to integers', () => {
  const sheet = createSheet(1, 1);
  setColWidth(sheet, 0, -50);
  assert.equal(colWidth(sheet, 0), MIN_COL_WIDTH);
  setColWidth(sheet, 0, 99999);
  assert.equal(colWidth(sheet, 0), MAX_COL_WIDTH);
  setColWidth(sheet, 0, 137.6);
  assert.equal(colWidth(sheet, 0), 138);
  setRowHeight(sheet, 0, -50);
  assert.equal(rowHeight(sheet, 0), 16);
  setRowHeight(sheet, 0, 123.4);
  assert.equal(rowHeight(sheet, 0), 123);
});

test('row/col sizes follow structural ops (insert/delete/clone/swap)', () => {
  const sheet = createSheet(3, 3);
  setColWidth(sheet, 1, 200);
  setRowHeight(sheet, 1, 50);

  insertRowsAt(sheet, 0); // everything shifts down one
  assert.equal(rowHeight(sheet, 2), 50);
  // Fresh rows/columns always start at the default size.
  assert.equal(rowHeight(sheet, 1), DEFAULT_ROW_HEIGHT);

  setRowHeight(sheet, 0, 60);
  cloneRows(sheet, 0, 0); // cloned row copies its height
  assert.equal(rowHeight(sheet, 1), 60);

  const sheet2 = createSheet(3, 3);
  setColWidth(sheet2, 0, 200);
  setColWidth(sheet2, 1, 300);
  swapCols(sheet2, 0, 0, 1, 1); // swap adjacent columns 0 and 1
  assert.equal(colWidth(sheet2, 0), 300);
  assert.equal(colWidth(sheet2, 1), 200);

  // Delete: sizes travel with their rows/columns leftward; the vacated
  // trailing slot falls back to the default.
  deleteCols(sheet2, 0);
  assert.equal(colWidth(sheet2, 0), 200);
  assert.equal(colWidth(sheet2, 1), DEFAULT_COL_WIDTH);
});

test('setColWidth/setRowHeight clamp to MIN..MAX and reject bad indices', () => {
  const sheet = createSheet(2, 2);
  assert.equal(setColWidth(sheet, 0, 5), true);
  assert.equal(colWidth(sheet, 0), MIN_COL_WIDTH);
  assert.equal(setColWidth(sheet, 0, 99999), true);
  assert.equal(colWidth(sheet, 0), MAX_COL_WIDTH);
  assert.equal(setColWidth(sheet, 0, MAX_COL_WIDTH), false); // unchanged
  assert.equal(setColWidth(sheet, 5, 120), false); // out of range
  assert.equal(setRowHeight(sheet, 1, 1), true);
  assert.equal(rowHeight(sheet, 1), MIN_ROW_HEIGHT);
  assert.equal(setRowHeight(sheet, 1, 99999), true);
  assert.equal(rowHeight(sheet, 1), MAX_ROW_HEIGHT);
});
