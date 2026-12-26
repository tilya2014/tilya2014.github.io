/**
 * core/workbookFile.js
 *
 * The .vwb workbook file format: a zip archive that keeps DATA, FORMAT and
 * SCRIPTS cleanly separated:
 *
 *   manifest.json          format version, sheet order, file references
 *   sheets/sheet-0.csv     sheet data (RFC 4180, UTF-8) — values only
 *   sheets/sheet-0.fmt.json  formatting for that sheet (styles + grid size)
 *   scripts/library.json   the script library (names + sources), optional
 *
 * Pure module: no DOM, no Vue — encode/decode are plain functions over
 * the core model, unit-tested in tests/workbookFile.test.mjs.
 *
 * Known fidelity limits (inherent to CSV):
 *  - a stored empty-string cell and a missing cell are indistinguishable;
 *    both load back as empty.
 *  - sheet ids are local counters and are regenerated on load; names +
 *    order are the real identity.
 */
import { sheetToCsv, parseCsv } from './csv.js';
import { makeSheet } from './workbook.js';
import { sanitizeWidgets } from './dashboard.js';
import { normalizeLibrary, createDefaultLibrary } from './scriptLibrary.js';
import { encodeZip, decodeZip, decodeJson } from './zipFile.js';

/** Magic string every .vwb manifest carries, so random zips are rejected. */
export const WORKBOOK_FORMAT = 'vue-workbook';
/** Bump only on breaking changes; unknown versions are rejected. */
export const FORMAT_VERSION = 1;
export const FILE_EXTENSION = '.vwb';

const csvName = (i) => `sheets/sheet-${i}.csv`;
const fmtName = (i) => `sheets/sheet-${i}.fmt.json`;
const MANIFEST = 'manifest.json';
const LIBRARY = 'scripts/library.json';

/** True when a cell carries any visible formatting. */
function isStyled(cell) {
  if (!cell) return false;
  const s = cell.style;
  if (!s) return false;
  return Boolean(
    s.bold || s.italic || s.underline ||
    (s.align && s.align !== 'left') || s.bg || s.color,
  );
}

/**
 * Encode a workbook (+ optional script library) as .vwb bytes.
 * @param {{sheets: Array, activeId: string}} book
 * @param {{scripts: Array, activeId: string}|null} [library]
 * @returns {Uint8Array}
 */
export function encodeWorkbook(book, library = null) {
  if (!book || !Array.isArray(book.sheets) || book.sheets.length === 0) {
    throw new Error('Cannot save an empty workbook.');
  }
  const files = [];
  const sheetRefs = [];

  book.sheets.forEach((sheet, i) => {
    files.push({ name: csvName(i), data: sheetToCsv(sheet) });

    // Collect only the styled cells; a sheet without formatting skips its
    // .fmt.json entirely (grid size still travels in the manifest).
    const styles = {};
    for (const [key, cell] of Object.entries(sheet.cells ?? {})) {
      if (isStyled(cell)) styles[key] = { ...cell.style };
    }
    const hasStyles = Object.keys(styles).length > 0;
    if (hasStyles) {
      files.push({ name: fmtName(i), data: JSON.stringify(styles) });
    }

    // Custom row/column sizes travel as sparse [index, pixels] pairs in the
    // manifest — only non-default sizes are recorded.
    const ref = {
      name: sheet.name,
      rows: sheet.rowCount,
      cols: sheet.colCount,
      csv: csvName(i),
      styles: hasStyles ? fmtName(i) : null,
    };
    const widths = compactSizes(sheet.colWidths, sheet.colCount);
    const heights = compactSizes(sheet.rowHeights, sheet.rowCount);
    if (widths) ref.colWidths = widths;
    if (heights) ref.rowHeights = heights;

    // Dashboard sheets keep their widget list in the manifest; the CSV
    // side of them stays empty.
    if (sheet.type === 'dashboard') {
      ref.type = 'dashboard';
      ref.widgets = sheet.widgets ?? [];
    }

    sheetRefs.push(ref);
  });

  const activeIndex = Math.max(0, book.sheets.findIndex((s) => s.id === book.activeId));
  files.push({
    name: MANIFEST,
    data: JSON.stringify({
      format: WORKBOOK_FORMAT,
      formatVersion: FORMAT_VERSION,
      activeIndex,
      sheets: sheetRefs,
    }),
  });

  const normalized = normalizeLibrary(library);
  if (normalized) {
    files.push({ name: LIBRARY, data: JSON.stringify(normalized) });
  }

  return encodeZip(files);
}

/**
 * Decode .vwb bytes back into a plain workbook + library object.
 * @param {Uint8Array|ArrayBuffer} bytes
 * @returns {{workbook: {sheets: Array, activeId: string}, library: object|null}}
 * @throws {Error} with a human-readable message for anything malformed.
 */
/** Sparse size array → [index, pixels] pairs; null when nothing custom. */
function compactSizes(sizes, len) {
  const pairs = [];
  for (let i = 0; i < len; i++) {
    const v = sizes?.[i];
    if (Number.isFinite(v)) pairs.push([i, Math.round(v)]);
  }
  return pairs.length ? pairs : null;
}

/**
 * Apply saved [index, pixels] pairs onto a sheet's sparse size array,
 * keeping only entries inside the grid bounds.
 */
function applySizes(sheet, pairs, axis) {
  if (!Array.isArray(pairs)) return;
  const len = axis === 'col' ? sheet.colCount : sheet.rowCount;
  const store = axis === 'col' ? sheet.colWidths : sheet.rowHeights;
  for (const p of pairs) {
    if (Array.isArray(p) && Number.isInteger(p[0]) && p[0] >= 0 && p[0] < len &&
        Number.isFinite(p[1]) && p[1] > 0) {
      store[p[0]] = Math.round(p[1]);
    }
  }
}

export function decodeWorkbook(bytes) {
  const entries = decodeZip(bytes);
  const manifest = decodeJson(entries, MANIFEST);

  if (!manifest || manifest.format !== WORKBOOK_FORMAT) {
    throw new Error('This zip is not a Vue Spreadsheet workbook.');
  }
  if (manifest.formatVersion !== FORMAT_VERSION) {
    throw new Error(
      `Unsupported workbook format version ${manifest.formatVersion ?? '(none)'} ` +
      `(this build understands version ${FORMAT_VERSION}).`,
    );
  }
  if (!Array.isArray(manifest.sheets) || manifest.sheets.length === 0) {
    throw new Error('Workbook manifest lists no sheets.');
  }

  const sheets = [];
  manifest.sheets.forEach((ref, i) => {
    if (!ref || typeof ref.name !== 'string') {
      throw new Error(`Sheet ${i} in the manifest is invalid.`);
    }
    const csvPath = ref.csv ?? csvName(i);
    if (!entries.has(csvPath)) {
      throw new Error(`Sheet "${ref.name}": its data file "${csvPath}" does not exist in the archive.`);
    }
    const text = new TextDecoder().decode(entries.get(csvPath));

    const grid = parseCsv(text);
    const rows = Math.max(Number.isInteger(ref.rows) ? ref.rows : 0, grid.length, 1);
    const cols = Math.max(
      Number.isInteger(ref.cols) ? ref.cols : 0,
      ...grid.map((line) => line.length),
      1,
    );
    const sheet = makeSheet(ref.name, rows, cols);

    if (ref.type === 'dashboard') {
      sheet.type = 'dashboard';
      sheet.widgets = sanitizeWidgets(ref.widgets);
    }

    // Values from the CSV grid.
    grid.forEach((line, r) => {
      line.forEach((value, c) => {
        if (value !== '') sheet.cells[`${r}:${c}`] = { value, style: {} };
      });
    });

    // Custom sizes (optional) restored from the manifest.
    applySizes(sheet, ref.colWidths, 'col');
    applySizes(sheet, ref.rowHeights, 'row');

    // Formatting (optional) layered on top — keys reference real cells.
    if (ref.styles && entries.has(ref.styles)) {
      const styles = decodeJson(entries, ref.styles);
      if (styles && typeof styles === 'object') {
        for (const [key, style] of Object.entries(styles)) {
          const cell = sheet.cells[key];
          if (cell && style && typeof style === 'object') {
            cell.style = { ...style };
          }
        }
      }
    }
    sheets.push(sheet);
  });

  const activeIndex = Math.min(
    Math.max(Number.isInteger(manifest.activeIndex) ? manifest.activeIndex : 0, 0),
    sheets.length - 1,
  );
  const workbook = { sheets, activeId: sheets[activeIndex].id };

  // Scripts are optional: a workbook without them opens with the default library.
  let library = null;
  if (entries.has(LIBRARY)) {
    library = normalizeLibrary(decodeJson(entries, LIBRARY));
  }

  return { workbook, library: library ?? createDefaultLibrary() };
}
