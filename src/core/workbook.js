/**
 * core/workbook.js
 *
 * A workbook is an ordered collection of named sheets plus the id of the
 * active one:
 *
 *   { sheets: [{ id, name, rowCount, colCount, cells }], activeId }
 *
 * Each sheet keeps the exact shape produced by core/model.js, so every
 * existing grid helper (getCell, setCell, insertRowsAt, csv, …) works on a
 * sheet unchanged. All functions here are pure domain logic — no Vue.
 */

let nextSheetId = 1;

/** Fresh unique id for a newly created sheet. */
export const nextId = () => `s${nextSheetId++}`;

/** Build a sheet record (model shape + identity). */
export function makeSheet(name, rowCount = 50, colCount = 26) {
  return { id: nextId(), name, rowCount, colCount, cells: {}, colWidths: [], rowHeights: [] };
}

/** A workbook with a single default sheet. */
export function createWorkbook(rowCount = 50, colCount = 26) {
  const first = makeSheet('Sheet 1', rowCount, colCount);
  return { sheets: [first], activeId: first.id };
}

export const getSheetById = (book, id) => book.sheets.find((s) => s.id === id) ?? null;

export const getActiveSheet = (book) => getSheetById(book, book.activeId) ?? book.sheets[0];

export function setActiveSheet(book, id) {
  const sheet = getSheetById(book, id);
  if (!sheet) return false;
  book.activeId = id;
  return true;
}

/**
 * Make `base` unique against the existing sheet names ("Sheet 2", "Sheet 2 2", …).
 * Whitespace is trimmed; an empty/invalid name falls back to `Sheet`.
 */
export function uniqueSheetName(book, base) {
  const trimmed = typeof base === 'string' ? base.trim() : '';
  const stem = trimmed || 'Sheet';
  const taken = new Set(book.sheets.map((s) => s.name.toLowerCase()));
  if (!taken.has(stem.toLowerCase())) return stem;
  for (let n = 2; ; n++) {
    const candidate = `${stem} ${n}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

/** Append a new sheet (auto-unique name when null) and return it. */
export function addSheet(book, name = null, rowCount = 50, colCount = 26) {
  const sheet = makeSheet(uniqueSheetName(book, name), rowCount, colCount);
  book.sheets.push(sheet);
  return sheet;
}

/**
 * Remove the sheet with `id`. The last remaining sheet can't be removed —
 * returns false in that case, otherwise true. The active id is repaired
 * when it pointed at the removed sheet.
 */
export function removeSheet(book, id) {
  const index = book.sheets.findIndex((s) => s.id === id);
  if (index === -1 || book.sheets.length <= 1) return false;
  book.sheets.splice(index, 1);
  if (book.activeId === id) {
    book.activeId = book.sheets[Math.min(index, book.sheets.length - 1)].id;
  }
  return true;
}

/**
 * Rename the sheet with `id` (deduplicated, trimmed). Returns true when the
 * name actually changed.
 */
export function renameSheet(book, id, name) {
  const sheet = getSheetById(book, id);
  const trimmed = typeof name === 'string' ? name.trim() : '';
  if (!sheet || !trimmed || trimmed === sheet.name) return false;
  const unique = uniqueSheetName(
    { sheets: book.sheets.filter((s) => s !== sheet) },
    trimmed,
  );
  sheet.name = unique;
  return true;
}

/**
 * Move the sheet with `id` by `delta` positions (−1 left, +1 right).
 * Out-of-range moves are clamped. Returns true when the order changed.
 */
export function moveSheet(book, id, delta) {
  const index = book.sheets.findIndex((s) => s.id === id);
  const target = index + delta;
  if (index === -1 || !delta || target < 0 || target >= book.sheets.length) return false;
  const [sheet] = book.sheets.splice(index, 1);
  book.sheets.splice(target, 0, sheet);
  return true;
}

/** Deep-clone a workbook into a plain snapshot object (history-friendly). */
export function cloneWorkbook(book) {
  return {
    activeId: book.activeId,
    sheets: book.sheets.map((s) => ({
      id: s.id,
      name: s.name,
      rowCount: s.rowCount,
      colCount: s.colCount,
      cells: Object.fromEntries(
        Object.entries(s.cells).map(([key, c]) => [key, { value: c.value, style: { ...c.style } }]),
      ),
      colWidths: [...(s.colWidths ?? [])],
      rowHeights: [...(s.rowHeights ?? [])],
      // Dashboard sheets carry their widget list; regular sheets keep
      // `type` undefined so the persisted shape stays unchanged.
      ...(s.type === 'dashboard' ? { type: 'dashboard', widgets: s.widgets } : {}),
    })),
  };
}
