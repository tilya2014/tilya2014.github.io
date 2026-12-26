/**
 * tests/history.test.mjs
 *
 * Tests for core/history.js — snapshot-based undo/redo.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createHistory, pushHistory, canUndo, canRedo,
  takeUndo, takeRedo, applySnapshot,
} from '../src/core/history.js';
import { createWorkbook, addSheet, cloneWorkbook } from '../src/core/workbook.js';
import { setCell, getCell } from '../src/core/model.js';

test('createHistory starts empty with a limit', () => {
  const h = createHistory();
  assert.deepEqual(h.past, []);
  assert.deepEqual(h.future, []);
  assert.equal(h.limit, 100);
  assert.equal(createHistory(5).limit, 5);
});

test('pushHistory enables undo and clears the redo branch', () => {
  const book = createWorkbook(3, 3);
  const h = createHistory();
  pushHistory(h, book);
  assert.ok(canUndo(h));
  assert.ok(!canRedo(h));

  takeUndo(h, book); // redo branch now non-empty
  assert.ok(canRedo(h));
  pushHistory(h, book); // new mutation clears redo
  assert.ok(!canRedo(h));
});

test('history respects its snapshot limit (oldest dropped)', () => {
  const book = createWorkbook(3, 3);
  const h = createHistory(2);
  pushHistory(h, book);
  pushHistory(h, book);
  pushHistory(h, book);
  assert.equal(h.past.length, 2);
});

test('snapshots are deep clones — later mutations cannot corrupt them', () => {
  const book = createWorkbook(3, 3);
  const sheet = book.sheets[0];
  setCell(sheet, 0, 0, { value: 'a', style: { bold: true } });
  const h = createHistory();
  pushHistory(h, book);

  // Mutate the live workbook after the snapshot was taken.
  setCell(sheet, 0, 0, { value: 'changed', style: { bold: false } });
  setCell(sheet, 1, 1, { value: 'new', style: {} });

  const snapshot = h.past[0];
  const snapSheet = snapshot.sheets[0];
  assert.equal(snapSheet.cells['0:0'].value, 'a');
  assert.equal(snapSheet.cells['0:0'].style.bold, true);
  assert.equal(snapSheet.cells['1:1'], undefined);
});

test('cloneWorkbook copies style objects by value', () => {
  const book = createWorkbook(2, 2);
  const sheet = book.sheets[0];
  setCell(sheet, 0, 0, { value: 'x', style: { align: 'center' } });
  const snap = cloneWorkbook(book);
  snap.sheets[0].cells['0:0'].style.align = 'right';
  assert.equal(sheet.cells['0:0'].style.align, 'center');
});

test('takeUndo / takeRedo move state between stacks', () => {
  const book = createWorkbook(3, 3);
  const h = createHistory();

  assert.equal(takeUndo(h, book), null); // nothing to undo
  assert.equal(takeRedo(h, book), null); // nothing to redo

  pushHistory(h, book);
  const prev = takeUndo(h, book);
  assert.ok(prev);
  assert.ok(canRedo(h));
  assert.ok(!canUndo(h));

  const next = takeRedo(h, book);
  assert.deepEqual(next, prev);
  assert.ok(canUndo(h));
  assert.ok(!canRedo(h));
});

test('full undo/redo round-trip restores the workbook exactly', () => {
  const book = createWorkbook(4, 4);
  const sheet = book.sheets[0];
  setCell(sheet, 0, 0, { value: 'first', style: {} });
  const h = createHistory();

  pushHistory(h, book); // state before edit
  setCell(sheet, 2, 2, { value: 'second', style: { bold: true } });

  // Undo: restore pre-edit state.
  const snapshot = takeUndo(h, book);
  applySnapshot(book, snapshot);
  assert.equal(getCell(book.sheets[0], 2, 2), null);
  assert.equal(getCell(book.sheets[0], 0, 0).value, 'first');

  // Redo: restore the edited state.
  const redo = takeRedo(h, book);
  applySnapshot(book, redo);
  assert.equal(getCell(book.sheets[0], 2, 2).value, 'second');
});

test('undo restores sheet-level structure (add/delete/move)', () => {
  const book = createWorkbook(3, 3);
  const first = book.sheets[0];
  const h = createHistory();

  pushHistory(h, book);
  addSheet(book, 'Data');
  addSheet(book, 'Extra');
  assert.equal(book.sheets.length, 3);

  applySnapshot(book, takeUndo(h, book));
  assert.equal(book.sheets.length, 1);
  assert.equal(book.sheets[0].id, first.id);
});

test('applySnapshot mutates the workbook in place (Vue-friendly)', () => {
  const book = createWorkbook(4, 4);
  const before = book;
  const other = createWorkbook(10, 5);
  applySnapshot(book, other);
  assert.equal(book, before); // same object reference
  assert.equal(book.rowCount === undefined, true);
  assert.equal(book.sheets[0].rowCount, 10);
  assert.equal(book.sheets[0].colCount, 5);
  assert.equal(book.activeId, other.activeId);
});
