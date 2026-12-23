/**
 * composables/useSpreadsheet.js
 *
 * The application store — the single place where reactive UI state meets
 * the pure domain layer (core/) and the persistence layer (state/).
 *
 * Architecture rules this module enforces:
 *  - Components NEVER import core mutation helpers directly. Every change
 *    goes through an action defined here, so it is automatically undoable
 *    and autosaved.
 *  - This is a module-level singleton: `useSpreadsheet()` returns the same
 *    store everywhere (provided once at the app root via provide/inject).
 *  - All domain logic stays in core/ (pure, framework-agnostic, testable).
 */
import { reactive, ref, computed, watch } from 'vue';
import {
  createSheet, getCell, setCell, removeCell,
  insertRowsAt, deleteRows, insertColsAt, deleteCols,
} from '../core/model.js';
import {
  createSelection, selectionRange, isCellInRange, clampRow, clampCol,
} from '../core/selection.js';
import {
  createHistory, pushHistory, canUndo, canRedo,
  takeUndo, takeRedo, applySnapshot,
} from '../core/history.js';
import { rangeToTsv, parseTsv } from '../core/clipboard.js';
import { sheetToCsv, parseCsv } from '../core/csv.js';
import { cellToLabel } from '../core/cellRef.js';
import {
  saveWorkbook, loadWorkbook,
  saveScriptPanelWidth, loadScriptPanelWidth,
} from '../state/persistence.js';
import { writeClipboard, readClipboard } from './useClipboard.js';
import { pickCsvFile, downloadCsv } from './useCsvFile.js';
import { createScriptRunner } from './useScriptRunner.js';

let instance = null;

/** Get the singleton store (created on first call). */
export function useSpreadsheet() {
  if (!instance) instance = createStore();
  return instance;
}

function createStore() {
  /* ------------------------------------------------------------------ */
  /* State                                                               */
  /* ------------------------------------------------------------------ */

  const sheet = reactive(createSheet(50, 26));
  const selection = reactive(createSelection(0, 0));
  /** { row, col, value } while a cell is being edited, otherwise null. */
  const editing = ref(null);
  const history = reactive(createHistory(100));
  /** Timestamp of the last successful autosave (null = never/failed). */
  const savedAt = ref(null);
  /** Name of the CSV file currently loaded/shown (used as the export name). */
  const fileName = ref('workbook.csv');

  // --- Script panel ------------------------------------------------------
  const scriptPanelOpen = ref(false);
  const scriptRunning = ref(false);
  const scriptRunner = createScriptRunner();
  /** Panel width in px; restored from localStorage, clamped on set. */
  const MIN_PANEL_WIDTH = 260;
  const MAX_PANEL_WIDTH = 1600;
  const scriptPanelWidth = ref(loadScriptPanelWidth() ?? 380);
  let widthSaveTimer = null;

  // Restore a previously saved workbook, if any.
  const restored = loadWorkbook();
  if (restored) applySnapshot(sheet, restored);

  /* ------------------------------------------------------------------ */
  /* Derived state                                                       */
  /* ------------------------------------------------------------------ */

  const range = computed(() => selectionRange(selection));
  const undoAvailable = computed(() => canUndo(history));
  const redoAvailable = computed(() => canRedo(history));

  const selectionLabel = computed(() => {
    const r = range.value;
    if (r.top === r.bottom && r.left === r.right) {
      return cellToLabel(r.top, r.left);
    }
    return `${cellToLabel(r.top, r.left)}:${cellToLabel(r.bottom, r.right)}`;
  });

  /**
   * Formatting state of the current selection, for toolbar highlighting.
   * A property counts as "on" only when EVERY cell in the range has it.
   */
  const styleState = computed(() => {
    const r = range.value;
    const state = { bold: true, italic: true, underline: true, align: 'left' };
    let alignMixed = false;
    for (let row = r.top; row <= r.bottom; row++) {
      for (let col = r.left; col <= r.right; col++) {
        const cell = getCell(sheet, row, col);
        if (!cell) {
          state.bold = state.italic = state.underline = false;
          alignMixed = true;
          continue;
        }
        state.bold = state.bold && !!cell.style.bold;
        state.italic = state.italic && !!cell.style.italic;
        state.underline = state.underline && !!cell.style.underline;
        const align = cell.style.align ?? 'left';
        if (state.align !== align) alignMixed = true;
        state.align = align;
      }
    }
    if (alignMixed) state.align = null;
    return state;
  });

  /* ------------------------------------------------------------------ */
  /* Internal helpers                                                    */
  /* ------------------------------------------------------------------ */

  const hasFormatting = (cell) => Object.keys(cell.style ?? {}).length > 0;

  /**
   * Clear a cell's content the Excel way: formatting is kept when the
   * cell has any style, otherwise the cell is removed entirely.
   */
  function clearCellContent(row, col) {
    const cell = getCell(sheet, row, col);
    if (!cell) return;
    if (hasFormatting(cell)) {
      setCell(sheet, row, col, { value: '', style: cell.style });
    } else {
      removeCell(sheet, row, col);
    }
  }

  function clampSelection() {
    selection.anchor.row = clampRow(selection.anchor.row, sheet.rowCount);
    selection.anchor.col = clampCol(selection.anchor.col, sheet.colCount);
    selection.focus.row = clampRow(selection.focus.row, sheet.rowCount);
    selection.focus.col = clampCol(selection.focus.col, sheet.colCount);
  }

  /* ------------------------------------------------------------------ */
  /* Selection actions                                                   */
  /* ------------------------------------------------------------------ */

  function selectCell(row, col) {
    if (editing.value) commitEditing();
    selection.anchor = { row, col };
    selection.focus = { row, col };
  }

  /** Move the focus cell (used by drag-select and keyboard navigation). */
  function setFocusCell(row, col) {
    selection.focus = { row, col };
  }

  function moveActive(dRow, dCol, extend = false) {
    const row = clampRow(selection.focus.row + dRow, sheet.rowCount);
    const col = clampCol(selection.focus.col + dCol, sheet.colCount);
    selection.focus = { row, col };
    if (!extend) selection.anchor = { row, col };
  }

  function selectRow(row) {
    selection.anchor = { row, col: 0 };
    selection.focus = { row, col: sheet.colCount - 1 };
  }

  function selectColumn(col) {
    selection.anchor = { row: 0, col };
    selection.focus = { row: sheet.rowCount - 1, col };
  }

  function selectAll() {
    selection.anchor = { row: 0, col: 0 };
    selection.focus = { row: sheet.rowCount - 1, col: sheet.colCount - 1 };
  }

  /** Set the selection to an explicit rectangular range (top-left/bottom-right). */
  function setRange(top, left, bottom, right) {
    selection.anchor = {
      row: clampRow(top, sheet.rowCount),
      col: clampCol(left, sheet.colCount),
    };
    selection.focus = {
      row: clampRow(bottom, sheet.rowCount),
      col: clampCol(right, sheet.colCount),
    };
  }

  /* ------------------------------------------------------------------ */
  /* Cell editing actions                                                */
  /* ------------------------------------------------------------------ */

  /**
   * Start editing a cell. `seed` (a single typed character) replaces the
   * content; without it the existing content is loaded for editing.
   */
  function beginEditing(row, col, seed = null) {
    const cell = getCell(sheet, row, col);
    editing.value = { row, col, value: seed !== null ? seed : (cell ? cell.value : '') };
  }

  function commitEditing() {
    if (!editing.value) return;
    const { row, col, value } = editing.value;
    const cell = getCell(sheet, row, col);
    const changed = value === '' ? !!cell : !cell || cell.value !== value;
    if (changed) {
      pushHistory(history, sheet);
      if (value === '') clearCellContent(row, col);
      else setCell(sheet, row, col, { value, style: cell ? { ...cell.style } : {} });
    }
    editing.value = null;
  }

  function cancelEditing() {
    editing.value = null;
  }

  /* ------------------------------------------------------------------ */
  /* Formatting actions                                                  */
  /* ------------------------------------------------------------------ */

  function setStyleProperty(prop, value) {
    const r = range.value;
    pushHistory(history, sheet);
    for (let row = r.top; row <= r.bottom; row++) {
      for (let col = r.left; col <= r.right; col++) {
        let cell = getCell(sheet, row, col);
        if (!cell) {
          // Format empty cells too (like Excel): create them with a style.
          setCell(sheet, row, col, { value: '', style: {} });
          cell = getCell(sheet, row, col);
        }
        cell.style = { ...cell.style, [prop]: value };
      }
    }
  }

  function toggleStyleProperty(prop) {
    const r = range.value;
    let allOn = true;
    for (let row = r.top; row <= r.bottom && allOn; row++) {
      for (let col = r.left; col <= r.right; col++) {
        const cell = getCell(sheet, row, col);
        if (!cell?.style[prop]) { allOn = false; break; }
      }
    }
    setStyleProperty(prop, !allOn);
  }

  const toggleBold = () => toggleStyleProperty('bold');
  const toggleItalic = () => toggleStyleProperty('italic');
  const toggleUnderline = () => toggleStyleProperty('underline');
  const setAlign = (align) => setStyleProperty('align', align);

  /* ------------------------------------------------------------------ */
  /* Clipboard actions (plain text / TSV — no formulas by design)        */
  /* ------------------------------------------------------------------ */

  const getCopyText = () => rangeToTsv(sheet, range.value);

  async function copySelection() {
    await writeClipboard(getCopyText());
  }

  async function cutSelection() {
    await writeClipboard(getCopyText());
    deleteSelection();
  }

  /** Paste raw TSV text at the focus cell, growing the sheet if needed. */
  function pasteText(text) {
    if (!text) return;
    const grid = parseTsv(text);
    const startRow = selection.focus.row;
    const startCol = selection.focus.col;

    let neededCols = startCol;
    for (const line of grid) neededCols = Math.max(neededCols, startCol + line.length);
    const neededRows = startRow + grid.length;

    pushHistory(history, sheet);
    if (neededRows > sheet.rowCount) sheet.rowCount = neededRows;
    if (neededCols > sheet.colCount) sheet.colCount = neededCols;

    grid.forEach((line, dr) => {
      line.forEach((value, dc) => {
        const row = startRow + dr;
        const col = startCol + dc;
        const cell = getCell(sheet, row, col);
        if (value === '') {
          if (cell) clearCellContent(row, col);
        } else {
          setCell(sheet, row, col, { value, style: cell ? { ...cell.style } : {} });
        }
      });
    });
  }

  async function pasteFromClipboard() {
    const text = await readClipboard();
    if (text !== null) pasteText(text);
  }

  /** Delete key: clear contents of the selection (keep formatting). */
  function deleteSelection() {
    const r = range.value;
    pushHistory(history, sheet);
    for (let row = r.top; row <= r.bottom; row++) {
      for (let col = r.left; col <= r.right; col++) {
        clearCellContent(row, col);
      }
    }
  }

  /* ------------------------------------------------------------------ */
  /* Row / column actions                                                */
  /* ------------------------------------------------------------------ */

  function insertRowAbove() {
    const r = range.value;
    pushHistory(history, sheet);
    insertRowsAt(sheet, r.top, r.bottom - r.top + 1);
  }

  function insertRowBelow() {
    const r = range.value;
    pushHistory(history, sheet);
    insertRowsAt(sheet, r.bottom + 1, r.bottom - r.top + 1);
  }

  function insertColumnLeft() {
    const r = range.value;
    pushHistory(history, sheet);
    insertColsAt(sheet, r.left, r.right - r.left + 1);
  }

  function insertColumnRight() {
    const r = range.value;
    pushHistory(history, sheet);
    insertColsAt(sheet, r.right + 1, r.right - r.left + 1);
  }

  // At least one row/column is always kept so the grid never collapses.
  function deleteSelectedRows() {
    const r = range.value;
    const count = Math.min(r.bottom - r.top + 1, sheet.rowCount - 1);
    if (count <= 0) return;
    pushHistory(history, sheet);
    deleteRows(sheet, r.top, count);
    clampSelection();
  }

  function deleteSelectedColumns() {
    const r = range.value;
    const count = Math.min(r.right - r.left + 1, sheet.colCount - 1);
    if (count <= 0) return;
    pushHistory(history, sheet);
    deleteCols(sheet, r.left, count);
    clampSelection();
  }

  /* ------------------------------------------------------------------ */
  /* History & workbook actions                                          */
  /* ------------------------------------------------------------------ */

  function undo() {
    if (editing.value) cancelEditing();
    const snapshot = takeUndo(history, sheet);
    if (snapshot) {
      applySnapshot(sheet, snapshot);
      clampSelection();
    }
  }

  function redo() {
    if (editing.value) cancelEditing();
    const snapshot = takeRedo(history, sheet);
    if (snapshot) {
      applySnapshot(sheet, snapshot);
      clampSelection();
    }
  }

  function newWorkbook() {
    pushHistory(history, sheet); // "New" itself is undoable.
    applySnapshot(sheet, createSheet());
    selection.anchor = { row: 0, col: 0 };
    selection.focus = { row: 0, col: 0 };
    editing.value = null;
    fileName.value = 'workbook.csv';
  }

  /* ------------------------------------------------------------------ */
  /* CSV import / export                                                 */
  /* ------------------------------------------------------------------ */

  /** Download the used region of the sheet as a CSV file. */
  function exportCsv() {
    downloadCsv(fileName.value, sheetToCsv(sheet));
  }

  /** Open the file picker and import the chosen CSV file. */
  async function importCsvDialog() {
    const picked = await pickCsvFile();
    if (picked) importCsvText(picked.text, picked.name);
  }

  /**
   * Replace the workbook contents with a parsed CSV grid. Undoable like
   * any other mutation; padded to the default grid size so a small file
   * still opens in a familiar-looking sheet.
   */
  function importCsvText(text, name = null) {
    const grid = parseCsv(text);
    if (grid.length === 0) return;
    let width = 0;
    for (const line of grid) width = Math.max(width, line.length);

    pushHistory(history, sheet);
    applySnapshot(sheet, createSheet(Math.max(grid.length, 50), Math.max(width, 26)));
    grid.forEach((line, r) => {
      line.forEach((value, c) => {
        if (value !== '') setCell(sheet, r, c, { value, style: {} });
      });
    });
    selection.anchor = { row: 0, col: 0 };
    selection.focus = { row: 0, col: 0 };
    editing.value = null;
    if (name) fileName.value = name;
  }

  /* ------------------------------------------------------------------ */
  /* Script actions (user JavaScript run against the sheet)              */
  /* ------------------------------------------------------------------ */

  function toggleScriptPanel() {
    scriptPanelOpen.value = !scriptPanelOpen.value;
  }

  /**
   * Set the script panel width (px), clamped to sane bounds. Persisted
   * with a small debounce so a resize drag writes localStorage once
   * instead of on every pointermove.
   */
  function setScriptPanelWidth(px) {
    if (!Number.isFinite(px)) return;
    scriptPanelWidth.value = Math.min(MAX_PANEL_WIDTH, Math.max(MIN_PANEL_WIDTH, Math.round(px)));
    clearTimeout(widthSaveTimer);
    widthSaveTimer = setTimeout(() => {
      saveScriptPanelWidth(scriptPanelWidth.value);
      widthSaveTimer = null;
    }, 250);
  }

  /**
   * Apply the grid produced by a script as a single undoable operation.
   * Only cells that actually changed are written; formatting is preserved.
   * Returns the number of cells that changed.
   */
  function applyScriptedGrid(grid) {
    if (!Array.isArray(grid)) return 0;
    const changes = [];
    for (let r = 0; r < grid.length; r++) {
      const line = Array.isArray(grid[r]) ? grid[r] : [];
      for (let c = 0; c < line.length; c++) {
        if (r >= sheet.rowCount || c >= sheet.colCount) continue;
        const next = line[c] == null ? '' : String(line[c]);
        const current = getCell(sheet, r, c)?.value ?? '';
        if (next !== current) changes.push({ r, c, next });
      }
    }
    if (changes.length === 0) return 0;

    pushHistory(history, sheet);
    for (const { r, c, next } of changes) {
      const cell = getCell(sheet, r, c);
      if (next === '') {
        clearCellContent(r, c); // Excel-like: keep formatting, drop content
      } else {
        setCell(sheet, r, c, { value: next, style: cell ? { ...cell.style } : {} });
      }
    }
    return changes.length;
  }

  /**
   * Run user JavaScript against a COPY of the current sheet.
   * The script never touches live state — its output grid is applied
   * afterwards as one undoable change (and only when it finished).
   */
  async function runScript(source) {
    if (scriptRunning.value) {
      return {
        values: [], logs: [], result: null, resultPresent: false, applied: 0,
        error: { name: 'BusyError', message: 'A script is already running.' },
      };
    }
    if (editing.value) commitEditing();
    scriptRunning.value = true;
    try {
      const r = range.value;
      const values = [];
      for (let row = 0; row < sheet.rowCount; row++) {
        const line = [];
        for (let col = 0; col < sheet.colCount; col++) {
          line.push(getCell(sheet, row, col)?.value ?? '');
        }
        values.push(line);
      }
      const out = await scriptRunner.run(source, {
        values,
        selection: { top: r.top, left: r.left, bottom: r.bottom, right: r.right },
      });
      const applied = out.error ? 0 : applyScriptedGrid(out.values);
      return { ...out, applied };
    } catch (err) {
      return {
        values: [], logs: [], result: null, resultPresent: false, applied: 0,
        error: { name: 'ScriptError', message: err?.message ?? String(err) },
      };
    } finally {
      scriptRunning.value = false;
    }
  }

  /* ------------------------------------------------------------------ */
  /* Autosave (debounced, reacts to ANY mutation of the sheet)           */
  /* ------------------------------------------------------------------ */

  let saveTimer = null;
  watch(
    sheet,
    () => {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        savedAt.value = saveWorkbook(sheet) ? Date.now() : null;
      }, 400);
    },
    { deep: true },
  );

  /* ------------------------------------------------------------------ */
  /* Public API                                                          */
  /* ------------------------------------------------------------------ */

  return {
    // state
    sheet,
    selection,
    editing,
    savedAt,
    fileName,
    // derived
    range,
    undoAvailable,
    redoAvailable,
    selectionLabel,
    styleState,
    // selection
    selectCell,
    setFocusCell,
    moveActive,
    selectRow,
    selectColumn,
    selectAll,
    setRange,
    // editing
    beginEditing,
    commitEditing,
    cancelEditing,
    // formatting
    toggleBold,
    toggleItalic,
    toggleUnderline,
    setAlign,
    // clipboard
    getCopyText,
    copySelection,
    cutSelection,
    pasteText,
    pasteFromClipboard,
    deleteSelection,
    // structure
    insertRowAbove,
    insertRowBelow,
    insertColumnLeft,
    insertColumnRight,
    deleteSelectedRows,
    deleteSelectedColumns,
    // history & workbook
    undo,
    redo,
    newWorkbook,
    // csv
    exportCsv,
    importCsvDialog,
    importCsvText,
    // scripts
    scriptPanelOpen,
    scriptRunning,
    toggleScriptPanel,
    scriptPanelWidth,
    setScriptPanelWidth,
    runScript,
  };
}
