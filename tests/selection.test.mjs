/**
 * tests/selection.test.mjs
 *
 * Tests for core/selection.js — anchor/focus selection logic.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createSelection, selectionRange, isCellInRange, clampRow, clampCol,
} from '../src/core/selection.js';

test('createSelection defaults to cell (0,0)', () => {
  assert.deepEqual(createSelection(), { anchor: { row: 0, col: 0 }, focus: { row: 0, col: 0 } });
  assert.deepEqual(createSelection(3, 5), { anchor: { row: 3, col: 5 }, focus: { row: 3, col: 5 } });
});

test('selectionRange normalises anchor/focus in any drag direction', () => {
  const expected = { top: 1, left: 2, bottom: 3, right: 5 };
  assert.deepEqual(selectionRange({ anchor: { row: 3, col: 5 }, focus: { row: 1, col: 2 } }), expected);
  assert.deepEqual(selectionRange({ anchor: { row: 1, col: 2 }, focus: { row: 3, col: 5 } }), expected);
});

test('isCellInRange honours inclusive boundaries', () => {
  const range = { top: 1, left: 1, bottom: 2, right: 2 };
  assert.ok(isCellInRange(range, 1, 1));
  assert.ok(isCellInRange(range, 2, 2));
  assert.ok(isCellInRange(range, 1, 2));
  assert.ok(!isCellInRange(range, 0, 1));
  assert.ok(!isCellInRange(range, 3, 1));
  assert.ok(!isCellInRange(range, 1, 0));
  assert.ok(!isCellInRange(range, 1, 3));
});

test('clampRow / clampCol stay inside grid bounds', () => {
  assert.equal(clampRow(5, 10), 5);
  assert.equal(clampRow(-1, 10), 0);
  assert.equal(clampRow(10, 10), 9);
  assert.equal(clampRow(0, 0), 0);
  assert.equal(clampCol(-4, 26), 0);
  assert.equal(clampCol(99, 26), 25);
});
