/**
 * tests/cellRef.test.mjs
 *
 * Tests for core/cellRef.js — label <-> coordinate translation.
 * Pure module, runs under `node --test tests/` with no browser.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { colToLabel, cellToLabel, rangeToRefLabel, parseCellRef, parseRangeRef } from '../src/core/cellRef.js';

test('colToLabel maps indices to Excel column letters', () => {
  assert.equal(colToLabel(0), 'A');
  assert.equal(colToLabel(25), 'Z');
  assert.equal(colToLabel(26), 'AA');
  assert.equal(colToLabel(27), 'AB');
  assert.equal(colToLabel(51), 'AZ');
  assert.equal(colToLabel(52), 'BA');
  assert.equal(colToLabel(701), 'ZZ');
  assert.equal(colToLabel(702), 'AAA');
});

test('cellToLabel builds "A1"-style labels from 0-based coords', () => {
  assert.equal(cellToLabel(0, 0), 'A1');
  assert.equal(cellToLabel(1, 2), 'C2');
  assert.equal(cellToLabel(22, 77), 'BZ23');
});

test('parseCellRef round-trips with cellToLabel', () => {
  for (const [row, col] of [[0, 0], [1, 2], [22, 77], [99, 25]]) {
    const label = cellToLabel(row, col);
    assert.deepEqual(parseCellRef(label), { row, col }, label);
  }
});

test('parseCellRef accepts lowercase, whitespace and multi-letter columns', () => {
  assert.deepEqual(parseCellRef('b3'), { row: 2, col: 1 });
  assert.deepEqual(parseCellRef('  BC23 '), { row: 22, col: 54 }); // B=2, C=3 → 2*26+3-1
  assert.deepEqual(parseCellRef('BZ23'), { row: 22, col: 77 });
});

test('parseCellRef rejects invalid references', () => {
  for (const bad of ['', 'A', '1A', 'A0', 'A-1', 'AB12C', null, undefined]) {
    assert.equal(parseCellRef(bad), null, String(bad));
  }
});

test('parseRangeRef handles single cells and ranges', () => {
  assert.deepEqual(parseRangeRef('B3'), { top: 2, left: 1, bottom: 2, right: 1 });
  assert.deepEqual(parseRangeRef('A1:C3'), { top: 0, left: 0, bottom: 2, right: 2 });
});

test('parseRangeRef normalises reversed ranges', () => {
  assert.deepEqual(parseRangeRef('C3:A1'), { top: 0, left: 0, bottom: 2, right: 2 });
});

test('parseRangeRef strips $ and lowercases input', () => {
  assert.deepEqual(parseRangeRef('$A$1:$b$2'), { top: 0, left: 0, bottom: 1, right: 1 });
});

test('parseRangeRef rejects malformed input', () => {
  for (const bad of ['', 'A1:B2:C3', 'A1:XX', '12:B3', null]) {
    assert.equal(parseRangeRef(bad), null, String(bad));
  }
});

test('rangeToRefLabel builds single-cell and range labels', () => {
  assert.equal(rangeToRefLabel(11, 1, 11, 1), 'B12');   // single cell
  assert.equal(rangeToRefLabel(0, 0, 9, 2), 'A1:C10');  // rectangular range
  assert.equal(rangeToRefLabel(0, 0, 0, 0), 'A1');
  assert.equal(rangeToRefLabel(22, 77, 22, 77), 'BZ23'); // multi-letter column
});

test('rangeToRefLabel normalises reversed corners', () => {
  assert.equal(rangeToRefLabel(9, 2, 0, 0), 'A1:C10');
  assert.equal(rangeToRefLabel(11, 1, 11, 1), 'B12');
});

test('rangeToRefLabel output round-trips through parseRangeRef', () => {
  for (const [t, l, b, r] of [[0, 0, 0, 0], [11, 1, 11, 1], [0, 0, 9, 2], [22, 77, 30, 80]]) {
    const label = rangeToRefLabel(t, l, b, r);
    assert.deepEqual(parseRangeRef(label), { top: t, left: l, bottom: b, right: r });
  }
});
