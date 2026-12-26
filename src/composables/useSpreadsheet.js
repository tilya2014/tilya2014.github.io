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
import { reactive, ref, computed, watch, nextTick, toRaw } from 'vue';
import {
  getCell, setCell, removeCell,
  insertRowsAt, deleteRows, insertColsAt, deleteCols, cloneRows, cloneCols,
  rotateRows, rotateCols, setColWidth, setRowHeight,
} from '../core/model.js';
import {
  createWorkbook, cloneWorkbook, uniqueSheetName,
  addSheet, removeSheet, renameSheet, moveSheet,
  getSheetById, getActiveSheet, setActiveSheet,
} from '../core/workbook.js';
import {
  createSelection, selectionRange, isCellInRange, clampRow, clampCol,
} from '../core/selection.js';
import {
  createHistory, pushHistory, canUndo, canRedo,
  takeUndo, takeRedo, applySnapshot,
} from '../core/history.js';
import { rangeToTsv, parseTsv } from '../core/clipboard.js';
import { sheetToCsv, parseCsv } from '../core/csv.js';
import { rangeToRefLabel } from '../core/cellRef.js';
import { detectLink, normalizeLink, isExternalLink, parseInternalRef } from '../core/links.js';
import { hiddenRowsFor, sortSheetRows } from '../core/filterSort.js';
import {
  saveWorkbook, loadWorkbook,
  saveScriptPanelWidth, loadScriptPanelWidth,
  loadScripts, saveScripts,
} from '../state/persistence.js';
import { writeClipboard, readClipboard } from './useClipboard.js';
import { pickCsvFile, pickJsonFile, pickWorkbookFile, downloadBlob, downloadCsv } from './useCsvFile.js';
import { encodeWorkbook, decodeWorkbook, FILE_EXTENSION } from '../core/workbookFile.js';
import { normalizeColor } from '../core/scriptApi.js';
import {
  createDefaultLibrary, utilityScripts, triggerScripts, setEnabled,
  setMode, setTrigger,
} from '../core/scriptLibrary.js';
import {
  isDashboard, makeDashboardSheet, collectControls, writeControlValue,
  addWidget, updateWidget, removeWidget, sanitizeWidgets, rehydrateSheet,
  setBoundCellValue,
} from '../core/dashboard.js';
import { diffGrids, triggersHit, createRunawayGuard } from '../core/triggerEngine.js';
import { jsonToGrid } from '../core/jsonTable.js';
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

  const workbook = reactive(createWorkbook());
  /** The sheet currently shown/edited (always one of workbook.sheets). */
  const sheet = computed(() => getActiveSheet(workbook));
  const selection = reactive(createSelection(0, 0));
  /** { row, col, value } while a cell is being edited, otherwise null. */
  const editing = ref(null);

  // --- Filter & sort (view state; NOT part of the undo history) --------
  /** sheetId → { col, values } filter definition (absent = no filter). */
  const columnFilters = ref({});
  /** sheetId → { col, dir } of the last sort per column (header badge only). */
  const sortSpecs = ref({});
  const history = reactive(createHistory(100));

  /**
   * Record an undo snapshot. The workbook is cloned from its RAW object:
   * walking a big grid through Vue's deep proxies costs several proxy
   * traps per cell, which dominated operation latency on large sheets.
   * Snapshots are plain objects either way, so behaviour is unchanged.
   */
  const pushHistoryRaw = () => pushHistory(history, toRaw(workbook));
  /** Timestamp of the last successful autosave (null = never/failed). */
  const savedAt = ref(null);

  // --- Workbook file (.vwb) ---------------------------------------------
  /** Name of the last saved/opened .vwb file (null = never saved). */
  const fileName = ref(null);
  /** True when the workbook or script library changed since the last save. */
  const dirty = ref(false);
  /**
   * Guard for the dirty flag: programmatic document swaps (open workbook)
   * must not count as "unsaved changes". Set while swapping, cleared on
   * the next tick — after the deep watchers have already flushed.
   */
  let suspendDirty = false;
  function withSuspendedDirty(fn) {
    suspendDirty = true;
    try { fn(); } finally { nextTick(() => { suspendDirty = false; }); }
  }

  // --- Script panel ------------------------------------------------------
  /**
   * The script library lives HERE (not in ScriptPanel) because .vwb files
   * carry it alongside the sheets. Still persisted to localStorage on
   * every change, so scripts survive page reloads independently too.
   */
  const library = ref(loadScripts() ?? createDefaultLibrary());
  const scriptPanelOpen = ref(false);
  const scriptRunning = ref(false);
  const scriptRunner = createScriptRunner();

  /* --- Trigger automation ("onchange" scripts) -----------------------
   * A deep watcher (POST flush, mounted only while an onchange script is
   * enabled) diffs mutations against the last observed grid; triggers
   * whose range was hit are debounced per script and run on the same
   * worker runner manual runs use. Script writes, undo/redo and file
   * opens set `suppressedSinceDiff` so automation never reacts to its own
   * output (and cannot loop). Results apply as normal undoable steps, so
   * Ctrl+Z reverts an auto-run. */
  const triggerOutputs = ref({}); // scriptId → console entries from auto-runs
  const lastGrids = new Map(); // sheetId → last observed value grid
  const triggerTimers = new Map(); // scriptId → pending debounce timer
  const triggerGuards = new Map(); // scriptId → runaway-loop guard
  // Batch bookkeeping: the watcher callback only schedules the heavy grid
  // rebuild + diff to a microtask, so a bulk operation (row/col
  // clone/move, paste, script write) diffs ONCE per batch. Suppressed
  // operations set `suppressedSinceDiff` synchronously BEFORE mutating,
  // so the deferred diff still knows the batch was automation output.
  let triggerDiffScheduled = false;
  let suppressedSinceDiff = false;

  /* --- Script mode & trigger settings ---------------------------------
   * Thin wrappers over the pure library helpers, for the ScriptPanel UI.
   * ------------------------------------------------------------------ */

  const sheetNames = computed(() => workbook.sheets.map((s) => s.name));

  /** Switch a script between manual / utility / onchange modes. */
  function setScriptMode(id, mode) {
    library.value = setMode(library.value, id, mode, sheet.value.name);
  }

  /** Update an onchange trigger's sheet and/or range ("A1:B10", "" = whole sheet). */
  function setScriptTrigger(id, { sheetName, range } = {}) {
    library.value = setTrigger(library.value, id, { sheetName, range });
  }

  /** Enable/disable an onchange trigger without losing its settings. */
  function setScriptEnabled(id, enabled) {
    library.value = setEnabled(library.value, id, enabled);
  }
  const TRIGGER_DEBOUNCE_MS = 400;
  /** Panel width in px; restored from localStorage, clamped on set. */
  const MIN_PANEL_WIDTH = 260;
  const MAX_PANEL_WIDTH = 1600;
  const scriptPanelWidth = ref(loadScriptPanelWidth() ?? 380);
  let widthSaveTimer = null;

  // Restore a previously saved workbook, if any (v2 format, or migrated
  // from the old single-sheet v1 storage).
  const restored = loadWorkbook();
  if (restored) {
    const records = [];
    for (const rec of restored.sheets) {
      // Dedupe names against the records built so far (not the live state).
      const fresh = rehydrateSheet(rec);
      fresh.name = uniqueSheetName({ sheets: records }, fresh.name);
      records.push(fresh);
    }
    workbook.sheets = records;
    const idx = Math.min(Math.max(restored.activeIndex, 0), records.length - 1);
    workbook.activeId = records[idx].id;
  }

  /* ------------------------------------------------------------------ */
  /* Derived state                                                       */
  /* ------------------------------------------------------------------ */

  const range = computed(() => selectionRange(selection));
  const undoAvailable = computed(() => canUndo(history));
  const redoAvailable = computed(() => canRedo(history));

  const selectionLabel = computed(() => {
    const r = range.value;
    return rangeToRefLabel(r.top, r.left, r.bottom, r.right);
  });

  /**
   * Formatting state of the current selection, for toolbar highlighting.
   * A property counts as "on" only when EVERY cell in the range has it.
   */
  const styleState = computed(() => {
    const r = range.value;
    const state = { bold: true, italic: true, underline: true, align: 'left', bg: null, color: null };
    let alignMixed = false;
    let bgMixed = false;
    let colorMixed = false;
    for (let row = r.top; row <= r.bottom; row++) {
      for (let col = r.left; col <= r.right; col++) {
        const cell = getCell(sheet.value, row, col);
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
        const bg = cell.style.bg ?? null;
        if (state.bg !== bg) bgMixed = true;
        state.bg = bg;
        const color = cell.style.color ?? null;
        if (state.color !== color) colorMixed = true;
        state.color = color;
      }
    }
    if (alignMixed) state.align = null;
    if (bgMixed) state.bg = null;
    if (colorMixed) state.color = null;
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
    const cell = getCell(sheet.value, row, col);
    if (!cell) return;
    if (hasFormatting(cell)) {
      setCell(sheet.value, row, col, { value: '', style: cell.style });
    } else {
      removeCell(sheet.value, row, col);
    }
  }

  function clampSelection() {
    selection.anchor.row = clampRow(selection.anchor.row, sheet.value.rowCount);
    selection.anchor.col = clampCol(selection.anchor.col, sheet.value.colCount);
    selection.focus.row = clampRow(selection.focus.row, sheet.value.rowCount);
    selection.focus.col = clampCol(selection.focus.col, sheet.value.colCount);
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
    let row = clampRow(selection.focus.row + dRow, sheet.value.rowCount);
    if (dRow !== 0 && hiddenRows.value.has(row)) {
      // Keyboard navigation steps over rows hidden by the active filter.
      let next = row + dRow;
      while (next >= 0 && next < sheet.value.rowCount && hiddenRows.value.has(next)) {
        next += dRow;
      }
      row = clampRow(next, sheet.value.rowCount);
    }
    const col = clampCol(selection.focus.col + dCol, sheet.value.colCount);
    selection.focus = { row, col };
    if (!extend) selection.anchor = { row, col };
  }

  function selectRow(row) {
    selection.anchor = { row, col: 0 };
    selection.focus = { row, col: sheet.value.colCount - 1 };
  }

  function selectColumn(col) {
    selection.anchor = { row: 0, col };
    selection.focus = { row: sheet.value.rowCount - 1, col };
  }

  function selectAll() {
    selection.anchor = { row: 0, col: 0 };
    selection.focus = { row: sheet.value.rowCount - 1, col: sheet.value.colCount - 1 };
  }

  /** Set the selection to an explicit rectangular range (top-left/bottom-right). */
  function setRange(top, left, bottom, right) {
    selection.anchor = {
      row: clampRow(top, sheet.value.rowCount),
      col: clampCol(left, sheet.value.colCount),
    };
    selection.focus = {
      row: clampRow(bottom, sheet.value.rowCount),
      col: clampCol(right, sheet.value.colCount),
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
    const cell = getCell(sheet.value, row, col);
    editing.value = { row, col, value: seed !== null ? seed : (cell ? cell.value : '') };
  }

  /**
   * Copy of a cell's style with auto-detected links applied: pasting or
   * typing a URL/anchor (re)links the cell; any other content removes a
   * link the cell used to carry. Links follow the content.
   */
  function withAutoLink(cell, value) {
    const style = cell ? { ...cell.style } : {};
    const detected = detectLink(value);
    if (detected) style.link = detected;
    else delete style.link;
    return style;
  }

  function commitEditing() {
    if (!editing.value) return;
    const { row, col, value } = editing.value;
    const cell = getCell(sheet.value, row, col);
    const changed = value === '' ? !!cell : !cell || cell.value !== value;
    if (changed) {
      pushHistoryRaw();
      if (value === '') clearCellContent(row, col);
      else setCell(sheet.value, row, col, { value, style: withAutoLink(cell, value) });
    }
    editing.value = null;
  }

  function cancelEditing() {
    editing.value = null;
  }

  /* ------------------------------------------------------------------ */
  /* Formatting actions                                                  */
  /* ------------------------------------------------------------------ */

  /**
   * Write one style property to every cell in the selection.
   * `value === null` (or false) CLEARS the property; the cell entry is
   * removed entirely when nothing but the value-less shell is left.
   */
  function setStyleProperty(prop, value) {
    const r = range.value;
    const clear = value === null || value === false;
    pushHistoryRaw();
    for (let row = r.top; row <= r.bottom; row++) {
      for (let col = r.left; col <= r.right; col++) {
        let cell = getCell(sheet.value, row, col);
        if (!cell) {
          if (clear) continue; // nothing to clear on a missing cell
          // Format empty cells too (like Excel): create them with a style.
          setCell(sheet.value, row, col, { value: '', style: {} });
          cell = getCell(sheet.value, row, col);
        }
        const style = { ...cell.style };
        if (clear) delete style[prop];
        else style[prop] = value;
        if (Object.keys(style).length === 0 && !cell.value) {
          removeCell(sheet.value, row, col);
        } else {
          cell.style = style;
        }
      }
    }
  }

  function toggleStyleProperty(prop) {
    const r = range.value;
    let allOn = true;
    for (let row = r.top; row <= r.bottom && allOn; row++) {
      for (let col = r.left; col <= r.right; col++) {
        const cell = getCell(sheet.value, row, col);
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
  /* Hyperlink actions                                                    */
  /* ------------------------------------------------------------------ */

  /**
   * Set (or clear, with null/'') a hyperlink on every cell of the
   * selection. External targets ("https://…", "mailto:…") open in the
   * browser; internal anchors ("#Sheet1!A1", "#B2") jump within the
   * workbook. Invalid input throws BEFORE any history is pushed.
   */
  function setSelectionLink(href) {
    const link = normalizeLink(href); // throws TypeError on garbage
    const r = range.value;
    pushHistoryRaw();
    for (let row = r.top; row <= r.bottom; row++) {
      for (let col = r.left; col <= r.right; col++) {
        const cell = getCell(sheet.value, row, col);
        const style = cell ? { ...cell.style } : {};
        if (link) style.link = link;
        else delete style.link;
        setCell(sheet.value, row, col, { value: cell ? cell.value : '', style });
      }
    }
  }

  /**
   * Follow a cell's link (Ctrl+click / context menu):
   *   - external  → opens in the browser (mailto: via location)
   *   - internal  → activates the target sheet and selects the cell
   * Returns true when the cell carried a usable link.
   */
  function followCellLink(row, col) {
    const href = getCell(sheet.value, row, col)?.style?.link;
    if (!href) return false;
    if (isExternalLink(href)) {
      if (href.startsWith('mailto:')) window.location.href = href;
      else window.open(href, '_blank', 'noopener');
      return true;
    }
    const target = parseInternalRef(href);
    if (!target) return false;
    if (target.sheetName !== null) {
      const names = workbook.sheets.map((s) => s.name);
      const found =
        workbook.sheets.find((s) => s.name === target.sheetName) ??
        workbook.sheets.find((s) => s.name.toLowerCase() === target.sheetName.toLowerCase());
      if (!found) return false; // dangling anchor: stay put
      if (editing.value) commitEditing();
      if (!setActiveSheetAction(found.id)) return false;
    }
    selectCell(
      clampRow(target.row, sheet.value.rowCount),
      clampCol(target.col, sheet.value.colCount),
    );
    return true;
  }

  /**
   * Background color for the selection: hex string ("#rrggbb"/"#rgb")
   * or null to clear. Invalid input throws BEFORE any history is pushed.
   */
  const setBgColor = (color) => setStyleProperty('bg', normalizeColor(color, 'background color'));
  /** Font color for the selection; null clears it. */
  const setFontColor = (color) => setStyleProperty('color', normalizeColor(color, 'font color'));

  /* ------------------------------------------------------------------ */
  /* Clipboard actions (plain text / TSV — no formulas by design)        */
  /* ------------------------------------------------------------------ */

  const getCopyText = () => rangeToTsv(sheet.value, range.value);

  async function copySelection() {
    await writeClipboard(getCopyText());
  }

  /** Copy the selection's A1-style reference ("B12" or "A1:C10"). */
  async function copySelectionReference() {
    const r = range.value;
    await writeClipboard(rangeToRefLabel(r.top, r.left, r.bottom, r.right));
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

    pushHistoryRaw();
    if (neededRows > sheet.value.rowCount) sheet.value.rowCount = neededRows;
    if (neededCols > sheet.value.colCount) sheet.value.colCount = neededCols;

    grid.forEach((line, dr) => {
      line.forEach((value, dc) => {
        const row = startRow + dr;
        const col = startCol + dc;
        const cell = getCell(sheet.value, row, col);
        if (value === '') {
          if (cell) clearCellContent(row, col);
        } else {
          setCell(sheet.value, row, col, { value, style: withAutoLink(cell, value) });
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
    pushHistoryRaw();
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
    pushHistoryRaw();
    insertRowsAt(sheet.value, r.top, r.bottom - r.top + 1);
  }

  function insertRowBelow() {
    const r = range.value;
    pushHistoryRaw();
    insertRowsAt(sheet.value, r.bottom + 1, r.bottom - r.top + 1);
  }

  function insertColumnLeft() {
    const r = range.value;
    pushHistoryRaw();
    insertColsAt(sheet.value, r.left, r.right - r.left + 1);
  }

  function insertColumnRight() {
    const r = range.value;
    pushHistoryRaw();
    insertColsAt(sheet.value, r.right + 1, r.right - r.left + 1);
  }

  // Alt+Shift+ArrowDown: clone the selected row(s) into the rows directly
  // below. The source rows don't move, so the selection is left untouched
  // (stays on the same cell) — pressing the shortcut again re-clones the
  // same source row below the previous clone.
  function cloneRowsDown() {
    const r = range.value;
    pushHistoryRaw();
    cloneRows(sheet.value, r.top, r.bottom);
  }

  // Alt+Shift+ArrowLeft: clone the selected column(s) into the columns
  // directly to the left. Sources shift right, so the selection is left
  // untouched (stays on the same cell), mirroring cloneRowsDown().
  function cloneColsLeft() {
    const r = range.value;
    pushHistoryRaw();
    cloneCols(sheet.value, r.left, r.right);
  }

  // Header drag-resize: the drag preview lives in SheetGrid; this commits
  // the final size (clamped + rounded in the model) to the store.
  function setColumnWidth(index, px) {
    setColWidth(sheet.value, index, px);
  }

  function setRowHeightAction(index, px) {
    setRowHeight(sheet.value, index, px);
  }

  // --- Ctrl+Arrow: move selected row(s)/column(s) -----------------------
  // Moves the selected band by ONE row/column per invocation: the band
  // shifts into the neighbouring line's slot and that line wraps around to
  // the band's opposite end (rotateRows/rotateCols), so nothing is
  // overwritten. The whole selection follows the band, keeping the same
  // cell within it. Blocked at the grid edges — there is no line to rotate
  // with.
  function shiftSelection(dRow, dCol) {
    selection.anchor.row = clampRow(selection.anchor.row + dRow, sheet.value.rowCount);
    selection.anchor.col = clampCol(selection.anchor.col + dCol, sheet.value.colCount);
    selection.focus.row = clampRow(selection.focus.row + dRow, sheet.value.rowCount);
    selection.focus.col = clampCol(selection.focus.col + dCol, sheet.value.colCount);
  }

  function moveRowUp() {
    const r = range.value;
    if (r.top - 1 < 0) return;
    pushHistoryRaw();
    if (!rotateRows(sheet.value, r.top, r.bottom, -1)) return;
    shiftSelection(-1, 0);
  }

  function moveRowDown() {
    const r = range.value;
    if (r.bottom + 1 >= sheet.value.rowCount) return;
    pushHistoryRaw();
    if (!rotateRows(sheet.value, r.top, r.bottom, 1)) return;
    shiftSelection(1, 0);
  }

  function moveColumnLeft() {
    const r = range.value;
    if (r.left - 1 < 0) return;
    pushHistoryRaw();
    if (!rotateCols(sheet.value, r.left, r.right, -1)) return;
    shiftSelection(0, -1);
  }

  function moveColumnRight() {
    const r = range.value;
    if (r.right + 1 >= sheet.value.colCount) return;
    pushHistoryRaw();
    if (!rotateCols(sheet.value, r.left, r.right, 1)) return;
    shiftSelection(0, 1);
  }

  // At least one row/column is always kept so the grid never collapses.
  function deleteSelectedRows() {
    const r = range.value;
    const count = Math.min(r.bottom - r.top + 1, sheet.value.rowCount - 1);
    if (count <= 0) return;
    pushHistoryRaw();
    deleteRows(sheet.value, r.top, count);
    clampSelection();
  }

  function deleteSelectedColumns() {
    const r = range.value;
    const count = Math.min(r.right - r.left + 1, sheet.value.colCount - 1);
    if (count <= 0) return;
    pushHistoryRaw();
    deleteCols(sheet.value, r.left, count);
    clampSelection();
  }

  /* ------------------------------------------------------------------ */
  /* History & workbook actions                                          */
  /* ------------------------------------------------------------------ */

  function undo() {
    if (editing.value) cancelEditing();
    const snapshot = takeUndo(history, toRaw(workbook));
    if (snapshot) {
      suppressedSinceDiff = true; // undo must not re-fire triggers
      applySnapshot(workbook, snapshot);
      clampSelection();
    }
  }

  function redo() {
    if (editing.value) cancelEditing();
    const snapshot = takeRedo(history, toRaw(workbook));
    if (snapshot) {
      suppressedSinceDiff = true; // redo must not re-fire triggers
      applySnapshot(workbook, snapshot);
      clampSelection();
    }
  }

  /** Put the selection back on A1 and drop any pending edit. */
  function resetSelection() {
    selection.anchor = { row: 0, col: 0 };
    selection.focus = { row: 0, col: 0 };
    editing.value = null;
  }

  function newWorkbook() {
    pushHistoryRaw(); // "New" itself is undoable.
    suppressedSinceDiff = true; // a fresh document is not an "edit"
    applySnapshot(workbook, cloneWorkbook(createWorkbook()));
    resetSelection();
    fileName.value = null; // a new document starts unsaved and unnamed
    columnFilters.value = {};
    sortSpecs.value = {};
  }

  /* ------------------------------------------------------------------ */
  /* Filter & sort actions                                               */
  /* ------------------------------------------------------------------ */

  /** Data rows hidden by the active sheet's filter (empty Set = none). */
  const hiddenRows = computed(() =>
    hiddenRowsFor(sheet.value, columnFilters.value[sheet.value.id] ?? null));
  /** Active filter definition for the current sheet ({ col, values } | null). */
  const activeFilter = computed(() => columnFilters.value[sheet.value.id] ?? null);
  /** Last sort spec for the current sheet ({ col, dir } | null). */
  const activeSort = computed(() => sortSpecs.value[sheet.value.id] ?? null);

  /** Apply a value filter to a column of the active sheet. */
  function setColumnFilter(col, values) {
    columnFilters.value = { ...columnFilters.value, [sheet.value.id]: { col, values } };
  }

  /** Remove the active sheet's column filter. */
  function clearColumnFilter() {
    const rest = { ...columnFilters.value };
    delete rest[sheet.value.id];
    columnFilters.value = rest;
  }

  /** Remove filters on every sheet (used by undo of a sheet deletion). */
  function clearFiltersForSheet(id) {
    const f = { ...columnFilters.value };
    delete f[id];
    columnFilters.value = f;
    const s = { ...sortSpecs.value };
    delete s[id];
    sortSpecs.value = s;
  }

  /** Sort the active sheet's data rows by `col`; an undoable data change. */
  function sortColumn(col, dir = 'asc') {
    pushHistoryRaw();
    sortSheetRows(sheet.value, col, dir);
    sortSpecs.value = { ...sortSpecs.value, [sheet.value.id]: { col, dir } };
  }

  /** Forget the header's sort badge (the sorted data itself is undoable). */
  function clearSortSpec() {
    const rest = { ...sortSpecs.value };
    delete rest[sheet.value.id];
    sortSpecs.value = rest;
  }

  /* ------------------------------------------------------------------ */
  /* Sheet (tab) management                                              */
  /* ------------------------------------------------------------------ */

  /**
   * Switch the visible sheet; commits a pending edit and resets A1.
   * Returns true when the sheet is active afterwards (already active,
   * or successfully switched); false when the id does not exist.
   */
  function setActiveSheetAction(id) {
    if (id === workbook.activeId) return true;
    if (editing.value) commitEditing();
    if (!setActiveSheet(workbook, id)) return false;
    resetSelection();
    return true;
  }

  /** Append a new sheet (named after `name` when given) and show it. */
  function addSheetAction(name = null) {
    if (editing.value) commitEditing();
    pushHistoryRaw();
    addSheet(workbook, name);
    const created = workbook.sheets[workbook.sheets.length - 1];
    workbook.activeId = created.id;
    resetSelection();
  }

  /* ------------------------------------------------------------------ */
  /* Dashboard sheets (HTML widget surfaces)                             */
  /* ------------------------------------------------------------------ */

  /** The active sheet when it is a dashboard, otherwise null. */
  const dashboardSheet = computed(() => (isDashboard(sheet.value) ? sheet.value : null));

  /** Create an empty dashboard sheet and make it active. */
  function addDashboardSheetAction(name = null) {
    if (editing.value) commitEditing();
    pushHistoryRaw();
    const created = makeDashboardSheet(workbook, name);
    workbook.sheets.push(created);
    workbook.activeId = created.id;
    resetSelection();
    return created;
  }

  /** Live control values of a dashboard: { controlName: value }.
   *  Widgets bound to a sheet cell report the live cell value. */
  function dashboardControls(sheetId) {
    const s = getSheetById(workbook, sheetId);
    return isDashboard(s) ? collectControls(s, workbook.sheets) : {};
  }

  /** Set a control's live value (every widget with that control name).
   *  Cell-bound widgets also write their bound cell (bidirectional). */
  function setControlValue(sheetId, name, value) {
    const s = getSheetById(workbook, sheetId);
    if (!isDashboard(s)) return false;
    writeControlValue(s, name, value, workbook.sheets);
    return true;
  }

  /**
   * Set one widget's value by id — used by input/select widgets. When the
   * widget has a cell binding, the bound cell is written too, so edits
   * flow into the sheet (and grid edits flow back via live resolution).
   */
  function setWidgetValue(sheetId, id, value) {
    const s = getSheetById(workbook, sheetId);
    if (!isDashboard(s)) return false;
    const w = (s.widgets ?? []).find((x) => x.id === id);
    if (!w) return false;
    const v = value == null ? '' : String(value);
    if (w.control) {
      // Keeps every widget sharing the control name in sync + cells.
      writeControlValue(s, w.control, v, workbook.sheets);
    } else {
      w.value = v;
      setBoundCellValue(w.binding, v, workbook.sheets);
    }
    return true;
  }

  /** Replace a dashboard's whole widget list (manual JSON editing). */
  function updateDashboardWidgets(sheetId, widgets) {
    const s = getSheetById(workbook, sheetId);
    if (!isDashboard(s)) return false;
    pushHistoryRaw();
    s.widgets = sanitizeWidgets(widgets);
    return true;
  }

  /** Add one widget to a dashboard. */
  function addDashboardWidget(sheetId, widget) {
    const s = getSheetById(workbook, sheetId);
    if (!isDashboard(s)) return null;
    pushHistoryRaw();
    return addWidget(s, widget);
  }

  /** Patch one widget's fields (shallow merge). */
  function updateDashboardWidget(sheetId, id, patch) {
    const s = getSheetById(workbook, sheetId);
    if (!isDashboard(s)) return null;
    pushHistoryRaw();
    return updateWidget(s, id, patch);
  }

  /** Remove a widget by id. */
  function removeDashboardWidget(sheetId, id) {
    const s = getSheetById(workbook, sheetId);
    if (!isDashboard(s)) return false;
    pushHistoryRaw();
    return removeWidget(s, id);
  }

  /**
   * Run a library script as a dashboard button press.
   *
   * The script sees the dashboard's control values through `controls`
   * and can write them back (`controls.x = …` → result.controlUpdates,
   * applied to the live widgets). Grid writes only land when the button
   * widget configured a Target Sheet — dashboards have no grid of their
   * own, so an untargeted script cannot scribble on the sheet you happen
   * to be looking at.
   */
  async function runDashboardScript(sheetId, scriptId, opts = {}) {
    const busy = () => ({
      values: [], logs: [], result: null, resultPresent: false, controlUpdates: {}, applied: 0,
    });
    const fail = (message) => ({ ...busy(), error: { name: 'DashboardError', message } });
    const dash = getSheetById(workbook, sheetId);
    if (!isDashboard(dash)) return fail('That sheet is not a dashboard.');
    // Match by id; fall back to name for widgets saved before scripts
    // were stored by id (legacy .vwb / localStorage workbooks).
    const script = library.value.scripts.find(
      (s) => s.id === scriptId || s.name === scriptId,
    );
    if (!script) return fail('Script not found in the library.');
    if (scriptRunning.value) return fail('A script is already running.');
    if (editing.value) commitEditing();
    scriptRunning.value = true;
    try {
      const r = range.value;
      const sheets = workbook.sheets.map((s) => ({
        name: s.name,
        values: sheetGridOf(s),
        styles: stylesMapOf(s),
      }));
      const activeIndex = Math.max(0, workbook.sheets.findIndex((s) => s.id === workbook.activeId));
      const utilPrelude = utilityScripts(library.value)
        .filter((u) => u.id !== scriptId)
        .map((u) => u.source)
        .join('\n;\n');
      const fullSource = utilPrelude ? `${utilPrelude}\n;\n${script.source}` : script.source;
      // Optional writable target sheet (button widget's targetSheet).
      let targetIndex = null;
      const targetName = typeof opts.targetSheet === 'string' ? opts.targetSheet.trim() : '';
      if (targetName) {
        const idx = workbook.sheets.findIndex((s) => s.name === targetName);
        if (idx !== -1 && !isDashboard(workbook.sheets[idx])) targetIndex = idx;
      }
      const out = await scriptRunner.run(fullSource, {
        sheets,
        activeIndex,
        selection: { top: r.top, left: r.left, bottom: r.bottom, right: r.right },
        controls: collectControls(dash, workbook.sheets),
      }, targetIndex);
      if (out.error) return out;
      // Control writes → live widget values (not undoable, like typing);
      // cell-bound controls also land in their bound sheet cell.
      for (const [name, value] of Object.entries(out.controlUpdates ?? {})) {
        writeControlValue(dash, name, value, workbook.sheets);
      }
      // Grid writes only when a real target sheet was configured.
      const applied = targetIndex === null
        ? 0
        : applyScriptedGrid(out.values, workbook.sheets[targetIndex], out.styles, out.formatTouched);
      return { ...out, applied };
    } catch (err) {
      return { ...busy(), error: { name: 'ScriptError', message: err?.message ?? String(err) } };
    } finally {
      scriptRunning.value = false;
    }
  }

  /** Delete a sheet. The last remaining sheet cannot be deleted. */
  function deleteSheetAction(id) {
    if (workbook.sheets.length <= 1) return false;
    if (!getSheetById(workbook, id)) return false;
    if (editing.value && id === workbook.activeId) cancelEditing();
    pushHistoryRaw();
    removeSheet(workbook, id);
    clearFiltersForSheet(id);
    resetSelection();
    return true;
  }

  /** Rename a sheet (uniquified when the name is already taken). */
  function renameSheetAction(id, name) {
    const trimmed = typeof name === 'string' ? name.trim() : '';
    const current = getSheetById(workbook, id);
    if (!current || !trimmed || trimmed === current.name) return false;
    pushHistoryRaw();
    renameSheet(workbook, id, trimmed);
    return true;
  }

  /** Move a sheet left (-1) or right (+1) among the tabs. */
  function moveSheetAction(id, delta) {
    const idx = workbook.sheets.findIndex((s) => s.id === id);
    const target = idx + delta;
    if (idx === -1 || target < 0 || target >= workbook.sheets.length) return false;
    pushHistoryRaw();
    moveSheet(workbook, id, delta);
    return true;
  }

  /* ------------------------------------------------------------------ */
  /* CSV import / export                                                 */
  /* ------------------------------------------------------------------ */

  /**
   * Download the used region of the ACTIVE sheet as a CSV file named
   * after the sheet (CSV itself has no notion of multiple sheets).
   */
  function exportCsv() {
    const safe = getActiveSheet(workbook).name.replace(/[\\/:*?"<>|]/g, '_');
    downloadCsv(`${safe}.csv`, sheetToCsv(sheet.value));
  }

  /** Open the file picker and import the chosen CSV file. */
  async function importCsvDialog() {
    const picked = await pickCsvFile();
    if (picked) importCsvText(picked.text, picked.name);
  }

  /** Strip a file extension, so "data.csv"/"data.json" both give "data". */
  function baseName(fileName) {
    return fileName.replace(/\.[^.]+$/, '');
  }

  /**
   * Create a NEW sheet from a parsed grid (CSV or JSON import) and make
   * it active. Undoable like any other mutation; padded to the default
   * grid size so a small file still opens in a familiar-looking sheet.
   * Returns the new sheet's name, or null when the grid was empty.
   */
  function applyImportedGrid(grid, name = null) {
    if (grid.length === 0) return null;
    let width = 0;
    for (const line of grid) width = Math.max(width, line.length);

    if (editing.value) commitEditing();
    pushHistoryRaw();
    addSheet(workbook, name, Math.max(grid.length, 50), Math.max(width, 26));
    const created = workbook.sheets[workbook.sheets.length - 1]; // reactive proxy
    workbook.activeId = created.id;
    // Build the cell map OFF-reactivity and install it in a single
    // assignment: per-cell setCell on the proxy would fire one reactive
    // write + render invalidation per cell (seconds on a 100k-cell CSV).
    const cells = {};
    grid.forEach((line, r) => {
      line.forEach((value, c) => {
        if (value !== '') cells[`${r}:${c}`] = { value, style: {} };
      });
    });
    created.cells = cells;
    resetSelection();
    return created.name;
  }

  /** Add a new sheet holding a parsed CSV file's grid. */
  function importCsvText(text, name = null) {
    return applyImportedGrid(parseCsv(text), name ? baseName(name) : null);
  }

  /**
   * Add a new sheet holding a JSON array converted to a grid (see
   * core/jsonTable.js). Bad JSON surfaces as an alert instead of an
   * exception escaping the menu handler.
   */
  function importJsonText(text, name = null) {
    let grid;
    try {
      grid = jsonToGrid(text);
    } catch (err) {
      window.alert(`Could not import JSON: ${err.message}`);
      return null;
    }
    return applyImportedGrid(grid, name ? baseName(name) : null);
  }

  /** Open the file picker and import the chosen JSON file as a table. */
  async function importJsonDialog() {
    const picked = await pickJsonFile();
    if (picked) importJsonText(picked.text, picked.name);
  }

  /* ------------------------------------------------------------------ */
  /* Workbook file (.vwb) save / open                                    */
  /* ------------------------------------------------------------------ */

  /**
   * Download the WHOLE document (every sheet + the script library) as a
   * .vwb file. Reuses the last file name when one is known, otherwise
   * falls back to the active sheet's name. Returns true on success.
   */
  function saveWorkbookFile() {
    let bytes;
    try {
      bytes = encodeWorkbook(workbook, library.value);
    } catch (err) {
      window.alert(`Could not save workbook: ${err.message}`);
      return false;
    }
    const safeBase = (fileName.value ? baseName(fileName.value) : getActiveSheet(workbook).name)
      .replace(/[\\/:*?"<>|]/g, '_');
    const name = `${safeBase}${FILE_EXTENSION}`;
    downloadBlob(name, bytes);
    fileName.value = name;
    dirty.value = false;
    return true;
  }

  /**
   * Replace the whole document with a decoded .vwb payload (sheets get
   * fresh ids; names are deduped against each other). History is cleared:
   * undoing across an "open" would resurrect the previous document.
   */
  function openWorkbook(decoded) {
    if (editing.value) commitEditing();
    suppressedSinceDiff = true; // opening a file is not an "edit"
    withSuspendedDirty(() => {
      const records = [];
      for (const rec of decoded.workbook.sheets) {
        const fresh = rehydrateSheet(rec);
        fresh.name = uniqueSheetName({ sheets: records }, fresh.name);
        records.push(fresh);
      }
      const activeIdx = Math.max(
        0,
        decoded.workbook.sheets.findIndex((s) => s.id === decoded.workbook.activeId),
      );
      workbook.sheets = records;
      workbook.activeId = records[activeIdx].id;
      history.past.length = 0;
      history.future.length = 0;
      library.value = decoded.library ?? createDefaultLibrary();
      dirty.value = false;
    });
    columnFilters.value = {};
    sortSpecs.value = {};
    resetSelection();
  }

  /** Open the file picker and load the chosen .vwb workbook. */
  async function openWorkbookDialog() {
    const picked = await pickWorkbookFile();
    if (!picked) return false;
    let decoded;
    try {
      decoded = decodeWorkbook(picked.bytes);
    } catch (err) {
      window.alert(`Could not open workbook: ${err.message}`);
      return false;
    }
    if (editing.value) commitEditing();
    openWorkbook(decoded);
    fileName.value = picked.name.endsWith(FILE_EXTENSION)
      ? picked.name
      : `${baseName(picked.name)}${FILE_EXTENSION}`;
    return true;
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
  function applyScriptedGrid(grid, targetSheet = sheet.value, styles = {}, formatTouched = []) {
    if (!Array.isArray(grid)) return 0;
    const changes = [];
    for (let r = 0; r < grid.length; r++) {
      const line = Array.isArray(grid[r]) ? grid[r] : [];
      for (let c = 0; c < line.length; c++) {
        if (r >= targetSheet.rowCount || c >= targetSheet.colCount) continue;
        const next = line[c] == null ? '' : String(line[c]);
        const current = getCell(targetSheet, r, c)?.value ?? '';
        if (next !== current) changes.push({ r, c, next });
      }
    }

    // Formatting the script touched: apply the returned style ({} clears).
    const styleChanges = [];
    for (const key of Array.isArray(formatTouched) ? formatTouched : []) {
      const m = /^(\d+):(\d+)$/.exec(String(key));
      if (!m) continue;
      const r = Number(m[1]);
      const c = Number(m[2]);
      if (r >= targetSheet.rowCount || c >= targetSheet.colCount) continue;
      styleChanges.push({ r, c, style: styles[key] ?? {} });
    }

    if (changes.length === 0 && styleChanges.length === 0) return 0;

    pushHistoryRaw();
    suppressedSinceDiff = true; // script writes must never re-fire triggers
    for (const { r, c, style } of styleChanges) {
      const cell = getCell(targetSheet, r, c);
      if (Object.keys(style).length === 0) {
        // Formatting cleared: drop the entry, or strip just the style.
        if (cell) {
          if (!cell.value) removeCell(targetSheet, r, c);
          else cell.style = {};
        }
      } else {
        setCell(targetSheet, r, c, { value: cell?.value ?? '', style: { ...style } });
      }
    }
    for (const { r, c, next } of changes) {
      const cell = getCell(targetSheet, r, c);
      if (next === '') {
        // Excel-like: keep formatting, drop content.
        if (cell && hasFormatting(cell)) {
          setCell(targetSheet, r, c, { value: '', style: cell.style });
        } else {
          removeCell(targetSheet, r, c);
        }
      } else {
        setCell(targetSheet, r, c, { value: next, style: cell ? { ...cell.style } : {} });
      }
    }
    return changes.length + styleChanges.length;
  }

  /**
   * Run user JavaScript against a COPY of the current sheet.
   * The script never touches live state — its output grid is applied
   * afterwards as one undoable change (and only when it finished).
   */
  async function runScript(source, scriptId = null) {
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
      // Snapshot EVERY sheet (plain copies), so scripts can read all of
      // them through the `workbook` API. `sheet` stays the active one.
      const sheets = workbook.sheets.map((s) => ({
        name: s.name,
        values: sheetGridOf(s),
        styles: stylesMapOf(s),
      }));
      const activeIndex = Math.max(0, workbook.sheets.findIndex((s) => s.id === workbook.activeId));
      // Utility scripts are predefined for every manual run too (the
      // new-script hint promises them), unless the running script IS one.
      const utilPrelude = utilityScripts(library.value)
        .filter((u) => u.id !== scriptId)
        .map((u) => u.source)
        .join('\n;\n');
      const fullSource = utilPrelude ? `${utilPrelude}\n;\n${source}` : source;
      const out = await scriptRunner.run(fullSource, {
        sheets,
        activeIndex,
        selection: { top: r.top, left: r.left, bottom: r.bottom, right: r.right },
      });
      const applied = out.error ? 0 : applyScriptedGrid(out.values, sheet.value, out.styles, out.formatTouched);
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

  /** Plain 2-D values grid of any sheet (reactive or plain). */
  function sheetGridOf(s) {
    const values = [];
    for (let row = 0; row < s.rowCount; row++) {
      const line = [];
      for (let col = 0; col < s.colCount; col++) {
        line.push(getCell(s, row, col)?.value ?? '');
      }
      values.push(line);
    }
    return values;
  }

  /** Sparse "r:c" style map for one sheet, for the script snapshot. */
  function stylesMapOf(s) {
    const styles = {};
    for (const [key, cell] of Object.entries(s.cells ?? {})) {
      if (cell?.style && Object.keys(cell.style).length > 0) styles[key] = { ...cell.style };
    }
    return styles;
  }

  /* ------------------------------------------------------------------ */
  /* Trigger automation ("onchange" scripts)                             */
  /* ------------------------------------------------------------------ */

  function pushTriggerLog(scriptId, type, text) {
    const entries = triggerOutputs.value[scriptId] ?? (triggerOutputs.value[scriptId] = []);
    entries.push({ type, text });
    if (entries.length > 200) entries.splice(0, entries.length - 200);
  }

  /** Run one onchange script against the CURRENT workbook state. */
  async function runTriggerScript(scriptId) {
    const script = library.value.scripts.find((s) => s.id === scriptId);
    if (!script || script.mode !== 'onchange' || script.enabled === false) return;
    const targetIndex = workbook.sheets.findIndex((s) => s.name === script.trigger?.sheetName);
    if (targetIndex < 0) return; // sheet renamed/deleted — stale trigger

    let guard = triggerGuards.get(scriptId);
    if (!guard) {
      guard = createRunawayGuard();
      triggerGuards.set(scriptId, guard);
    }
    if (guard.note()) {
      // Would otherwise loop forever (e.g. a trigger editing its own range).
      library.value = setEnabled(library.value, scriptId, false);
      pushTriggerLog(scriptId, 'error',
        `Trigger "${script.name}" was disabled automatically: more than 10 runs in 5 s (runaway loop). Re-enable it in the Scripts panel if this was intentional.`);
      return;
    }

    if (editing.value) commitEditing();
    const r = range.value;
    // Enabled utility scripts run as a prelude (except this one itself).
    const prelude = utilityScripts(library.value)
      .filter((u) => u.id !== scriptId)
      .map((u) => u.source)
      .join('\n;\n');
    const source = prelude ? `${prelude}\n;\n${script.source}` : script.source;
    const sheets = workbook.sheets.map((s) => ({ name: s.name, values: sheetGridOf(s), styles: stylesMapOf(s) }));
    const activeIndex = Math.max(0, workbook.sheets.findIndex((s) => s.id === workbook.activeId));

    scriptRunning.value = true;
    try {
      const out = await scriptRunner.runQueued(
        source,
        { sheets, activeIndex, selection: { top: r.top, left: r.left, bottom: r.bottom, right: r.right } },
        targetIndex, // trigger runs WRITE to their configured sheet
      );
      for (const line of Array.isArray(out.logs) ? out.logs : []) pushTriggerLog(scriptId, 'log', String(line));
      if (out.error) {
        pushTriggerLog(scriptId, 'error', `${out.error.name}: ${out.error.message}`);
        return;
      }
      const applied = applyScriptedGrid(out.values, workbook.sheets[targetIndex], out.styles, out.formatTouched);
      if (applied > 0) {
        pushTriggerLog(scriptId, 'log', `Auto-run applied ${applied} changed cell(s). Ctrl+Z reverts.`);
      }
    } finally {
      scriptRunning.value = false;
    }
  }

  /**
   * Deep-watcher entry point — deliberately CHEAP: it only schedules one
   * deferred diff. The previous per-mutation grid rebuild + diff made bulk
   * operations (row/col clone/move) quadratic: thousands of cell writes
   * each triggered a full workbook scan. The watcher runs at POST flush,
   * so Vue coalesces every mutation of one operation (one tick) into a
   * single callback — critically, a sync deep watcher re-walks the whole
   * reactive workbook on EVERY key set, which dominated bulk edits.
   * Suppressed operations set `suppressedSinceDiff` synchronously before
   * mutating, so the deferred diff still knows the batch was automation
   * output and only re-seeds instead of firing triggers.
   */
  function onWorkbookMutated() {
    if (triggerDiffScheduled) return;
    triggerDiffScheduled = true;
    queueMicrotask(runTriggerDiff);
  }

  /** Deferred trigger diff: runs once per batch of workbook mutations. */
  function runTriggerDiff() {
    triggerDiffScheduled = false;
    const suppressed = suppressedSinceDiff;
    suppressedSinceDiff = false;
    const grids = workbook.sheets.map((s) => sheetGridOf(s));
    if (suppressed) {
      workbook.sheets.forEach((s, i) => lastGrids.set(s.id, grids[i]));
      return;
    }
    const sheetNames = workbook.sheets.map((s) => s.name);
    workbook.sheets.forEach((s, i) => {
      const before = lastGrids.get(s.id);
      lastGrids.set(s.id, grids[i]);
      if (!before) return; // unseen sheet (ids are fresh after new/open)
      const rect = diffGrids(before, grids[i]);
      if (!rect) return;
      const hits = triggersHit(triggerScripts(library.value), {
        sheetName: s.name, changedRect: rect, sheetNames,
      });
      for (const script of hits) {
        clearTimeout(triggerTimers.get(script.id));
        triggerTimers.set(script.id, setTimeout(() => {
          triggerTimers.delete(script.id);
          runTriggerScript(script.id);
        }, TRIGGER_DEBOUNCE_MS));
      }
    });
  }

  /* The deep watcher exists ONLY to feed trigger automation, so it is
   * mounted only while at least one onchange script is enabled: with no
   * triggers, mutations cost nothing (even a post-flush deep watcher
   * re-walks the reactive workbook once per tick). On mount the grids are
   * cleared so the immediate diff seeds silently — edits made while no
   * trigger was enabled must never fire when one gets enabled later. */
  let stopTriggerWatch = null;
  function syncTriggerWatch() {
    const active = triggerScripts(library.value).length > 0;
    if (active && !stopTriggerWatch) {
      lastGrids.clear();
      stopTriggerWatch = watch(workbook, onWorkbookMutated, {
        deep: true, flush: 'post', immediate: true,
      });
    } else if (!active && stopTriggerWatch) {
      stopTriggerWatch();
      stopTriggerWatch = null;
    }
  }
  syncTriggerWatch();

  // Forget timer/guard/output state for scripts that were deleted or
  // replaced (e.g. by opening a file with a different library), and keep
  // the trigger watcher mounted in sync with what's enabled.
  watch(library, (lib) => {
    syncTriggerWatch();
    const alive = new Set(lib.scripts.map((s) => s.id));
    for (const [id, timer] of triggerTimers) {
      if (!alive.has(id)) { clearTimeout(timer); triggerTimers.delete(id); }
    }
    for (const id of triggerGuards.keys()) if (!alive.has(id)) triggerGuards.delete(id);
    for (const id of Object.keys(triggerOutputs.value)) {
      if (!alive.has(id)) delete triggerOutputs.value[id];
    }
  });

  function clearTriggerOutputs(scriptId) {
    if (scriptId === undefined) triggerOutputs.value = {};
    else delete triggerOutputs.value[scriptId];
  }

  /* ------------------------------------------------------------------ */
  /* Autosave (debounced, reacts to ANY mutation of the workbook)        */
  /* ------------------------------------------------------------------ */

  let saveTimer = null;
  watch(
    workbook,
    () => {
      if (!suspendDirty) dirty.value = true;
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        savedAt.value = saveWorkbook(workbook) ? Date.now() : null;
      }, 400);
    },
    { deep: true },
  );

  // Script edits are part of the .vwb file, so they mark it dirty too.
  watch(
    library,
    (value) => {
      if (!suspendDirty) dirty.value = true;
      saveScripts(value);
    },
    { deep: true },
  );

  /* ------------------------------------------------------------------ */
  /* Public API                                                          */
  /* ------------------------------------------------------------------ */

  return {
    // state
    sheets: computed(() => workbook.sheets),
    sheet,
    activeId: computed(() => workbook.activeId),
    activeSheetName: computed(() => getActiveSheet(workbook).name),
    selection,
    editing,
    savedAt,
    // derived
    range,
    undoAvailable,
    redoAvailable,
    selectionLabel,
    styleState,
    // filter & sort
    hiddenRows,
    activeFilter,
    activeSort,
    setColumnFilter,
    clearColumnFilter,
    clearAllFilters: () => { columnFilters.value = {}; },
    sortColumn,
    clearSortSpec,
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
    // links
    setSelectionLink,
    followCellLink,
    setAlign,
    setBgColor,
    setFontColor,
    // clipboard
    getCopyText,
    copySelection,
    copySelectionReference,
    cutSelection,
    pasteText,
    pasteFromClipboard,
    deleteSelection,
    // structure
    insertRowAbove,
    insertRowBelow,
    insertColumnLeft,
    insertColumnRight,
    cloneRowsDown,
    cloneColsLeft,
    setColumnWidth,
    setRowHeightAction,
    moveRowUp,
    moveRowDown,
    moveColumnLeft,
    moveColumnRight,
    deleteSelectedRows,
    deleteSelectedColumns,
    // history & workbook
    undo,
    redo,
    newWorkbook,
    // sheets (tabs)
    setActiveSheet: setActiveSheetAction,
    addSheet: addSheetAction,
    // dashboards
    dashboardSheet,
    addDashboardSheet: addDashboardSheetAction,
    dashboardControls,
    setControlValue,
    setWidgetValue,
    updateDashboardWidgets,
    addDashboardWidget,
    updateDashboardWidget,
    removeDashboardWidget,
    runDashboardScript,
    deleteSheet: deleteSheetAction,
    renameSheet: renameSheetAction,
    moveSheet: moveSheetAction,
    // csv
    exportCsv,
    importCsvDialog,
    importCsvText,
    importJsonDialog,
    importJsonText,
    // workbook file (.vwb)
    fileName,
    dirty,
    library,
    saveWorkbookFile,
    openWorkbookDialog,
    openWorkbook,
    // scripts
    scriptPanelOpen,
    scriptRunning,
    toggleScriptPanel,
    scriptPanelWidth,
    setScriptPanelWidth,
    runScript,
    triggerOutputs,
    clearTriggerOutputs,
    sheetNames,
    setScriptMode,
    setScriptTrigger,
    setScriptEnabled,
  };
}
