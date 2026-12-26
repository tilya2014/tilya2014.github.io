/**
 * tests/workbookFile.test.mjs — .vwb container round-trips and validation.
 * Run with: node --test tests/  (from vue-spreadsheet/)
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeWorkbook, decodeWorkbook, WORKBOOK_FORMAT } from '../src/core/workbookFile.js';
import { createWorkbook, makeSheet } from '../src/core/workbook.js';
import { setCell, setColWidth, setRowHeight, colWidth, rowHeight } from '../src/core/model.js';
import { createDefaultLibrary } from '../src/core/scriptLibrary.js';

/** Plain (non-reactive) book with the given sheets, for tests. */
function bookWith(sheets) {
  return { sheets, activeId: sheets[sheets.length - 1].id };
}

test('round-trips values, styles and grid dimensions', () => {
  const s1 = makeSheet('Data', 60, 30);
  setCell(s1, 0, 0, { value: 'Name', style: { bold: true } });
  setCell(s1, 1, 0, { value: 'Ötzi, "the ice man"\nand more', style: {} });
  setCell(s1, 2, 3, { value: '42', style: { italic: true, align: 'right' } });
  const s2 = makeSheet('Empty', 50, 26); // no cells at all
  const book = bookWith([s1, s2]);

  const decoded = decodeWorkbook(encodeWorkbook(book, createDefaultLibrary()));

  assert.deepEqual(
    decoded.workbook.sheets.map((s) => ({ name: s.name, rowCount: s.rowCount, colCount: s.colCount })),
    [
      { name: 'Data', rowCount: 60, colCount: 30 },
      { name: 'Empty', rowCount: 50, colCount: 26 },
    ],
  );
  const ds1 = decoded.workbook.sheets[0];
  assert.equal(ds1.cells['0:0'].value, 'Name');
  assert.deepEqual(ds1.cells['0:0'].style, { bold: true });
  assert.equal(ds1.cells['1:0'].value, 'Ötzi, "the ice man"\nand more');
  assert.deepEqual(ds1.cells['2:3'].style, { italic: true, align: 'right' });
  assert.equal(Object.keys(ds1.cells).length, 3);
  assert.equal(Object.keys(decoded.workbook.sheets[1].cells).length, 0);
  // Sheet ids are regenerated on load; active points at the last sheet.
  const active = decoded.workbook.sheets.find((s) => s.id === decoded.workbook.activeId);
  assert.equal(active.name, 'Empty');
});

test('round-trips the script library verbatim', () => {
  const library = {
    scripts: [
      { id: 'a', name: 'Main', source: 'sheet.set(0, 0, "x"); // über' },
      { id: 'b', name: 'Helper', source: '' },
    ],
    activeId: 'b',
  };
  const decoded = decodeWorkbook(encodeWorkbook(createWorkbook(), library));
  assert.deepEqual(decoded.library.scripts.map((s) => s.source), library.scripts.map((s) => s.source));
  assert.deepEqual(decoded.library.scripts.map((s) => s.name), ['Main', 'Helper']);
  assert.equal(decoded.library.activeId, 'b');
});

test('missing/invalid library falls back to the default library', () => {
  const book = createWorkbook();
  // Encode with a broken library by hand-crafting via normalize behaviour:
  const decoded = decodeWorkbook(encodeWorkbook(book, { scripts: 'nope' }));
  assert.ok(Array.isArray(decoded.library.scripts) && decoded.library.scripts.length >= 1);
});

test('rejects non-workbook zips and wrong format versions', async () => {
  const { encodeZip } = await import('../src/core/zipFile.js');
  assert.throws(() => decodeWorkbook(encodeZip([{ name: 'hello.txt', data: 'hi' }])), /missing/i);

  // Valid container, wrong version: patch the manifest by re-encoding.
  const { encodeWorkbook: enc } = await import('../src/core/workbookFile.js');
  // Build manually: manifest with formatVersion 99.
  const manifest = JSON.stringify({ format: WORKBOOK_FORMAT, formatVersion: 99, sheets: [] });
  const bytes = encodeZip([{ name: 'manifest.json', data: manifest }]);
  assert.throws(() => decodeWorkbook(bytes), /format version/);
});

test('rejects manifests with unknown/invalid sheet files', async () => {
  const { encodeZip } = await import('../src/core/zipFile.js');
  const base = { format: WORKBOOK_FORMAT, formatVersion: 1 };
  // Sheet references a csv that does not exist in the archive.
  const missing = encodeZip([{
    name: 'manifest.json',
    data: JSON.stringify({ ...base, sheets: [{ name: 'X', csv: 'sheets/ghost.csv' }] }),
  }]);
  assert.throws(() => decodeWorkbook(missing), /does not exist/);

  // Manifest's sheets field is not a list.
  const badSheets = encodeZip([{
    name: 'manifest.json',
    data: JSON.stringify({ ...base, sheets: 'nope' }),
  }]);
  assert.throws(() => decodeWorkbook(badSheets), /lists no sheets/);
});

test('empty workbook round-trips (values only)', () => {
  const book = createWorkbook();
  const decoded = decodeWorkbook(encodeWorkbook(book, createDefaultLibrary()));
  assert.equal(decoded.workbook.sheets.length, 1);
  assert.equal(Object.keys(decoded.workbook.sheets[0].cells).length, 0);
});

test('round-trips custom row/col sizes as sparse entries', () => {
  const s = makeSheet('Sized', 50, 26);
  setColWidth(s, 3, 250);
  setRowHeight(s, 7, 60);
  const book = bookWith([s]);

  const decoded = decodeWorkbook(encodeWorkbook(book, createDefaultLibrary()));
  const ds = decoded.workbook.sheets[0];
  assert.equal(colWidth(ds, 3), 250);
  assert.equal(rowHeight(ds, 7), 60);
  // Untouched indices keep their defaults.
  assert.notEqual(colWidth(ds, 0), 250);
  assert.notEqual(rowHeight(ds, 0), 60);
});
