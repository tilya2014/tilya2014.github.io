/**
 * core/filterSort.js
 *
 * Header-driven sorting and filtering (Excel-style):
 *  - sortSheetRows permutes the data rows (row 0 is the header band and
 *    never moves); cells and custom row heights travel with their rows.
 *  - columnValues collects the unique values of a column for the filter
 *    checklist.
 *  - hiddenRowsFor maps a filter definition { col, values } to the set of
 *    data rows that should be hidden.
 * No Vue imports — pure domain logic, like the rest of core/.
 */
import { getCell, cellKey } from './model.js';

/** Cell value as the filter/sort sees it: a string ('' means blank). */
function valueAt(sheet, row, col) {
  const cell = getCell(sheet, row, col);
  return cell == null ? '' : String(cell.value ?? '');
}

/** Text comparator used for both the checklist order and non-numeric sorts. */
const textCompare = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

/**
 * Excel-style comparison of two values for a column sort:
 *  - blanks always sort last, in BOTH directions (the caller flips `sign`
 *    for descending; blanks ignore it);
 *  - two numeric-looking values compare numerically (so 9 < 10);
 *  - everything else compares as text.
 */
export function compareValues(a, b, sign = 1) {
  const aBlank = a === '';
  const bBlank = b === '';
  if (aBlank || bBlank) return aBlank && bBlank ? 0 : aBlank ? 1 : -1;
  const na = Number(a);
  const nb = Number(b);
  if (Number.isFinite(na) && Number.isFinite(nb)) return sign * (na - nb);
  return sign * textCompare(a, b);
}

/**
 * Unique values present in a column (data rows only), sorted the way the
 * filter checklist shows them, plus whether the column contains blanks.
 */
export function columnValues(sheet, col) {
  const seen = new Set();
  let hasBlanks = false;
  for (let r = 1; r < sheet.rowCount; r++) {
    const v = valueAt(sheet, r, col);
    if (v === '') hasBlanks = true;
    else seen.add(v);
  }
  return { values: [...seen].sort(textCompare), hasBlanks };
}

/**
 * Set of data rows hidden by a filter definition { col, values }: every
 * data row whose column value is not one of `values` is hidden (blank cells
 * count as ''). A `null`/absent filter hides nothing.
 */
export function hiddenRowsFor(sheet, filter) {
  const hidden = new Set();
  if (!filter) return hidden;
  const allowed = new Set(filter.values ?? []);
  for (let r = 1; r < sheet.rowCount; r++) {
    if (!allowed.has(valueAt(sheet, r, filter.col))) hidden.add(r);
  }
  return hidden;
}

/**
 * Sort the data rows (1..rowCount-1) by column `col`, 'asc' or 'desc'.
 * The header band (row 0) stays put. The whole grid is rebuilt in one
 * sparse pass and assigned once, so the change is a single reactive update
 * and undo works through the normal snapshot history.
 */
export function sortSheetRows(sheet, col, dir = 'asc') {
  if (sheet.rowCount < 2) return 0;
  const sign = dir === 'desc' ? -1 : 1;
  const order = [];
  for (let r = 1; r < sheet.rowCount; r++) order.push(r);
  order.sort((a, b) => compareValues(valueAt(sheet, a, col), valueAt(sheet, b, col), sign));

  const srcCells = sheet.cells;
  const srcHeights = sheet.rowHeights ?? [];
  const next = {};
  const nextHeights = [];
  const put = (src, dest) => {
    for (let c = 0; c < sheet.colCount; c++) {
      const cell = srcCells[cellKey(src, c)];
      if (cell !== undefined) next[cellKey(dest, c)] = cell;
    }
    const h = srcHeights[src];
    if (h !== undefined) nextHeights[dest] = h;
  };
  put(0, 0); // the header band keeps its cells and height
  for (let i = 1; i < sheet.rowCount; i++) put(order[i - 1], i);
  sheet.cells = next;
  sheet.rowHeights = nextHeights;
  return sheet.rowCount - 1;
}
