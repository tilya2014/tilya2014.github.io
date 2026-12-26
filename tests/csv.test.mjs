/**
 * tests/csv.test.mjs
 *
 * RFC 4180 CSV serialize/parse and the TSV clipboard codec.
 * Pure core modules — no browser needed.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { csvField, sheetToCsv, parseCsv } from '../src/core/csv.js';
import { createSheet, setCell } from '../src/core/model.js';
import { rangeToTsv, parseTsv } from '../src/core/clipboard.js';

/* --- csvField escaping --------------------------------------------- */

test('csvField: plain values pass through', () => {
  assert.equal(csvField('abc'), 'abc');
  assert.equal(csvField(''), '');
  assert.equal(csvField(null), '');
  assert.equal(csvField(42), '42');
});

test('csvField: quotes only when necessary', () => {
  assert.equal(csvField('a,b'), '"a,b"');
  assert.equal(csvField('say "hi"'), '"say ""hi"""');
  assert.equal(csvField('line\nbreak'), '"line\nbreak"');
  assert.equal(csvField('a\rb'), '"a\rb"');
});

/* --- sheetToCsv ------------------------------------------------------ */

const mkSheet = (entries) => {
  const sheet = createSheet(10, 10);
  for (const [r, c, value] of entries) {
    setCell(sheet, r, c, { value, style: {} });
  }
  return sheet;
};

test('sheetToCsv: empty sheet yields empty string', () => {
  assert.equal(sheetToCsv(createSheet()), '');
});

test('sheetToCsv: joins with CRLF', () => {
  const sheet = mkSheet([[0, 0, 'a'], [0, 1, 'b'], [1, 0, 'c']]);
  assert.equal(sheetToCsv(sheet), 'a,b\r\nc,');
});

test('sheetToCsv: only the used region is written', () => {
  assert.equal(sheetToCsv(mkSheet([[0, 0, 'x']])), 'x');
  assert.equal(sheetToCsv(mkSheet([[2, 2, 'x']])), ',,\r\n,,\r\n,,x');
});

test('sheetToCsv: special characters are escaped', () => {
  assert.equal(sheetToCsv(mkSheet([[0, 0, 'a,b']])), '"a,b"');
});

/* --- parseCsv --------------------------------------------------------- */

test('parseCsv: simple grid', () => {
  assert.deepEqual(parseCsv('a,b\r\nc,d'), [['a', 'b'], ['c', 'd']]);
});

test('parseCsv: quoted fields with commas and newlines', () => {
  assert.deepEqual(parseCsv('"a,b",c'), [['a,b', 'c']]);
  assert.deepEqual(parseCsv('"line1\nline2",x'), [['line1\nline2', 'x']]);
});

test('parseCsv: escaped double quotes', () => {
  assert.deepEqual(parseCsv('"say ""hi"""'), [['say "hi"']]);
});

test('parseCsv: LF and CR line endings both work', () => {
  assert.deepEqual(parseCsv('a,b\nc,d'), [['a', 'b'], ['c', 'd']]);
  assert.deepEqual(parseCsv('a,b\rc,d'), [['a', 'b'], ['c', 'd']]);
});

test('parseCsv: BOM is stripped', () => {
  assert.deepEqual(parseCsv('\uFEFFa,b'), [['a', 'b']]);
});

test('parseCsv: rows are padded to rectangular', () => {
  assert.deepEqual(parseCsv('a,b\nc'), [['a', 'b'], ['c', '']]);
});

test('parseCsv: trailing blank lines dropped, blank inner rows kept', () => {
  assert.deepEqual(parseCsv('a\n\n'), [['a']]);
  assert.deepEqual(parseCsv('a\n\nb'), [['a'], [''], ['b']]);
});

test('parseCsv: empty input', () => {
  assert.deepEqual(parseCsv(''), []);
});

/* --- round trip -------------------------------------------------------- */

test('CSV round trip preserves awkward values', () => {
  // '' sits mid-grid: a final blank row would be dropped as a blank line.
  const values = ['plain', '', 'with,comma', 'with"quote', 'with\nnewline'];
  const sheet = createSheet(values.length, 1);
  values.forEach((v, r) => setCell(sheet, r, 0, { value: v, style: {} }));
  const parsed = parseCsv(sheetToCsv(sheet));
  assert.deepEqual(parsed.map((row) => row[0]), values);
});

test('a trailing empty value serialises as a blank line and parses back away', () => {
  const sheet = createSheet(2, 1);
  setCell(sheet, 0, 0, { value: 'x', style: {} });
  setCell(sheet, 1, 0, { value: '', style: {} });
  assert.equal(sheetToCsv(sheet), 'x\r\n');
  assert.deepEqual(parseCsv('x\r\n'), [['x']]);
});

/* --- clipboard TSV ------------------------------------------------------- */

test('rangeToTsv: tabs between columns, newlines between rows', () => {
  const sheet = mkSheet([[0, 0, 'a'], [0, 2, 'c']]);
  assert.equal(rangeToTsv(sheet, { top: 0, left: 0, bottom: 1, right: 2 }), 'a\t\tc\n\t\t');
});

test('parseTsv: basic split', () => {
  assert.deepEqual(parseTsv('a\tb\nc\td'), [['a', 'b'], ['c', 'd']]);
});

test('parseTsv: single trailing newline is dropped', () => {
  assert.deepEqual(parseTsv('a\tb\n'), [['a', 'b']]);
});

test('parseTsv: CRLF normalized', () => {
  assert.deepEqual(parseTsv('a\tb\r\nc'), [['a', 'b'], ['c']]);
});

test('TSV round trip: copy then paste back is lossless', () => {
  const sheet = mkSheet([[0, 0, 'x'], [0, 1, 'y'], [1, 0, 'z']]);
  const tsv = rangeToTsv(sheet, { top: 0, left: 0, bottom: 1, right: 1 });
  assert.deepEqual(parseTsv(tsv), [['x', 'y'], ['z', '']]);
});
