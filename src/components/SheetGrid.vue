<script setup>
/**
 * SheetGrid.vue
 *
 * The spreadsheet surface itself: sticky headers, a CSS-grid "canvas",
 * mouse selection (cell / row / column drag, Shift+click to extend),
 * an in-cell editor overlay
 * and all keyboard shortcuts. Every mutation goes through the store;
 * this component owns no spreadsheet state of its own (only transient
 * UI state: drag tracking, editor focus, context-menu position).
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useSpreadsheet } from '../composables/useSpreadsheet.js';
import { colToLabel } from '../core/cellRef.js';
import { columnValues } from '../core/filterSort.js';
import {
  getCell, colWidth, rowHeight,
  MIN_COL_WIDTH, MAX_COL_WIDTH, MIN_ROW_HEIGHT, MAX_ROW_HEIGHT,
} from '../core/model.js';
import { isCellInRange } from '../core/selection.js';

/** Layout constants, shared by the computed styles and the logic.
 *  Cell sizes are per-sheet in the store (drag-resizable via the header
 *  handles); only the fixed header band is constant. */
const HEADER_W = 46;
const HEADER_H = 26;

const store = useSpreadsheet();
const { sheet, selection, editing, range, sheets, activeId, hiddenRows, activeFilter, activeSort } = store;

// --- template refs & transient UI state ---------------------------
const viewport = ref(null);
const editInput = ref(null);
const ctxMenu = ref({ show: false, x: 0, y: 0 });
let drag = null; // non-reactive: { kind: 'cell'|'row'|'col', start? }

// --- derived layout -------------------------------------------------
// Cumulative edge offsets (offsets[col] = x of the column's left edge
// inside the canvas, offsets[0] = 0). Computed once per sheet change so
// the template stays O(cells) instead of O(cells * index).
const colOffsets = computed(() => {
  const out = [0];
  let x = 0;
  for (let c = 0; c < sheet.value.colCount; c++) {
    x += colWidth(sheet.value, c);
    out.push(x);
  }
  return out;
});
// When a column filter is active, hidden data rows are skipped entirely:
// visibleRows lists the real row indices that render, rowOffsets indexes
// THOSE positions (row 0 = header band is never hidden), and visPos maps
// a real row to its visible slot.
const visibleRows = computed(() => {
  const rows = [];
  for (let r = 0; r < sheet.value.rowCount; r++) {
    if (!hiddenRows.value.has(r)) rows.push(r);
  }
  return rows;
});
const rowOffsets = computed(() => {
  const out = [0];
  let y = 0;
  for (const r of visibleRows.value) {
    y += rowHeight(sheet.value, r);
    out.push(y);
  }
  return out;
});
const visPos = computed(() => {
  const m = new Map();
  visibleRows.value.forEach((r, i) => m.set(r, i));
  return m;
});
const colLeft = (col) => colOffsets.value[col];
// Offset of a real row's top edge; hidden rows have no slot (0 is a
// harmless fallback — they never render or receive focus).
const rowTop = (row) => {
  const p = visPos.value.get(row);
  return p === undefined ? 0 : rowOffsets.value[p];
};

// --- virtual viewport ---------------------------------------------------
// Only rows/columns inside (or near) the visible window are rendered as
// real grid tracks. The rest of the geometry lives in two spacer tracks
// (one before, one after the window), so scroll extents, sticky headers
// and all offset math stay exactly as if every track were rendered.
// Scroll offsets update at most once per animation frame; the viewport
// size comes from a ResizeObserver.
const BUFFER_ROWS = 12;
const BUFFER_COLS = 6;

const scrollY = ref(0);
const scrollX = ref(0);
// Sensible defaults so the first render (before the observer fires)
// already paints roughly one screenful instead of a flash of few cells.
const viewW = ref(1200);
const viewH = ref(800);

/** Index of the first offset >= target (binary search). */
function firstIndexAt(offs, target) {
  let lo = 0;
  let hi = offs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (offs[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// Data row r sits at HEADER_H + rowOffsets[r] (row 1 is the header band).
const rowRange = computed(() => {
  const offs = rowOffsets.value;
  const top = scrollY.value - HEADER_H;
  const first = firstIndexAt(offs, top);
  const last = firstIndexAt(offs, top + viewH.value);
  return {
    start: Math.max(0, first - BUFFER_ROWS),
    end: Math.min(visibleRows.value.length, last + BUFFER_ROWS),
  };
});

const colRange = computed(() => {
  const offs = colOffsets.value;
  const left = scrollX.value - HEADER_W;
  const first = firstIndexAt(offs, left);
  const last = firstIndexAt(offs, left + viewW.value);
  return {
    start: Math.max(0, first - BUFFER_COLS),
    end: Math.min(sheet.value.colCount, last + BUFFER_COLS),
  };
});

/** 0-based loop offset → real row/col index within the rendered window. */
const rowAt = (i) => visibleRows.value[rowRange.value.start + i];
const colAt = (j) => colRange.value.start + j;

const gridCols = computed(() => {
  const offs = colOffsets.value;
  const { start, end } = colRange.value;
  const parts = [`${HEADER_W}px`, `${offs[start]}px`];
  for (let c = start; c < end; c++) {
    parts.push(`${offs[c + 1] - offs[c]}px`);
  }
  parts.push(`${offs[offs.length - 1] - offs[end]}px`);
  return parts.join(' ');
});
const gridRows = computed(() => {
  const offs = rowOffsets.value;
  const { start, end } = rowRange.value;
  const parts = [`${HEADER_H}px`, `${offs[start]}px`];
  for (let r = start; r < end; r++) {
    parts.push(`${offs[r + 1] - offs[r]}px`);
  }
  parts.push(`${offs[offs.length - 1] - offs[end]}px`);
  return parts.join(' ');
});

// --- scroll & viewport-size tracking --------------------------------------

let scrollFrame = null;
function onViewportScroll() {
  closeFilterMenu(); // the popup is viewport-fixed; it would detach
  if (scrollFrame !== null) return; // coalesce bursts into one update
  scrollFrame = requestAnimationFrame(() => {
    scrollFrame = null;
    const vp = viewport.value;
    if (!vp) return;
    scrollY.value = vp.scrollTop;
    scrollX.value = vp.scrollLeft;
  });
}

let viewObserver = null;

// --- cell helpers (pure reads of the store) -------------------------
const colLabel = (col) => colToLabel(col);
const cellAt = (row, col) => getCell(sheet.value, row, col);
const isSelected = (row, col) => isCellInRange(range.value, row, col);
const isActive = (row, col) =>
  selection.focus.row === row && selection.focus.col === col;
const isRowSelected = (row) =>
  range.value.top <= row && row <= range.value.bottom;
const isColSelected = (col) =>
  range.value.left <= col && col <= range.value.right;

function cellClass(row, col) {
  return {
    'sg-cell': true,
    'is-selected': isSelected(row, col),
    'is-active': isActive(row, col),
    'is-link': !!cellAt(row, col)?.style?.link,
  };
}

/** Tooltip text for linked cells (href + how to follow it). */
function cellTitle(row, col) {
  const href = cellAt(row, col)?.style?.link;
  return href ? `${href} (Ctrl+click to follow)` : null;
}

function cellText(row, col) {
  const cell = cellAt(row, col);
  return cell ? cell.value : '';
}

/** Style for the cell BODY (background lives on the td, not the text). */
function cellStyle(row, col) {
  const cell = cellAt(row, col);
  const bg = cell?.style?.bg;
  return bg ? { background: bg } : null;
}

/** Style for the cell TEXT (font color lives here, over the background). */
function textStyle(row, col) {
  const cell = cellAt(row, col);
  if (!cell) return null;
  const s = cell.style ?? {};
  const style = {};
  if (s.bold) style.fontWeight = '700';
  if (s.italic) style.fontStyle = 'italic';
  if (s.underline) style.textDecoration = 'underline';
  if (s.align) style.textAlign = s.align;
  if (s.color) style.color = s.color;
  if (s.link) {
    // Hyperlink look: underline + browser-blue (unless a font color was
    // explicitly set, which wins).
    style.textDecoration = style.textDecoration ? `${style.textDecoration} underline` : 'underline';
    if (!s.color) style.color = '#0b57d0';
  }
  return Object.keys(style).length ? style : null;
}

// --- in-cell editor ---------------------------------------------------
// The editor is a single absolutely-positioned input overlaying the
// active cell. It lives INSIDE the scrollable canvas so it scrolls
// with the content and stays pixel-aligned with the edited cell.

const editorStyle = computed(() => {
  if (!editing.value) return null;
  const { row, col } = editing.value;
  return {
    left: `${HEADER_W + colLeft(col)}px`,
    top: `${HEADER_H + rowTop(row)}px`,
    width: `${colWidth(sheet.value, col)}px`,
    height: `${rowHeight(sheet.value, row)}px`,
  };
});

// Keep the focused cell visible on programmatic jumps: link-following
// (which may switch sheets), script selectCell(), etc.
watch(
  () => [sheet.value.id, selection.focus.row, selection.focus.col],
  async () => {
    await nextTick();
    closeFilterMenu(); // the column the menu belongs to may be gone
    ensureActiveVisible();
  },
);

watch(editing, async (value) => {
  if (!value) return;
  await nextTick(); // wait for the v-if input to be mounted
  const input = editInput.value;
  if (!input) return;
  input.focus();
  const end = input.value.length;
  input.setSelectionRange(end, end);
});

function onEditInput(event) {
  editing.value.value = event.target.value;
}

function commitEdit() {
  store.commitEditing();
}

function onEditKeydown(event) {
  const { row, col } = editing.value;
  switch (event.key) {
    case 'Enter':
      event.preventDefault();
      commitEdit();
      store.beginEditing(Math.min(row + 1, sheet.value.rowCount - 1), col);
      break;
    case 'Tab':
      event.preventDefault();
      commitEdit();
      store.beginEditing(row, Math.min(col + 1, sheet.value.colCount - 1));
      break;
    case 'Escape':
      event.preventDefault();
      store.cancelEditing();
      break;
    default:
      break;
  }
}

function onCellDblClick(row, col) {
  store.beginEditing(row, col);
}

// --- mouse selection (delegated from the canvas) ---------------------

function onMouseDown(event) {
  if (event.button !== 0) return;
  // Clicks inside the in-cell editor belong to the input itself: let the
  // browser handle them (caret placement, double-click word selection)
  // instead of committing the edit.
  if (event.target === editInput.value) return;
  if (editing.value) commitEdit();
  const handle = event.target.closest('[data-row],[data-col]');
  if (!handle) return;
  event.preventDefault();
  const shift = event.shiftKey;
  if (handle.classList.contains('sg-cell')) {
    const row = Number(handle.dataset.row);
    const col = Number(handle.dataset.col);
    if (shift) {
      // Shift+click extends the selection from the anchor cell (Excel
      // behaviour): only the focus moves, repeated shift-clicks grow and
      // shrink around the original anchor.
      store.setFocusCell(row, col);
      return;
    }
    if (event.ctrlKey || event.metaKey) {
      // Ctrl/Cmd+click follows hyperlinks (external or internal anchor).
      // A plain click only selects, so linked cells stay editable.
      store.followCellLink(row, col);
      return;
    }
    store.selectCell(row, col);
    drag = {
      kind: 'cell',
      moved: false,
      originX: event.clientX,
      originY: event.clientY,
    };
  } else if (handle.classList.contains('sg-colheader')) {
    const col = Number(handle.dataset.col);
    if (shift) {
      // Extend whole columns from the current selection's column span.
      const r = range.value;
      store.setRange(
        0, Math.min(r.left, col),
        sheet.value.rowCount - 1, Math.max(r.right, col),
      );
      return;
    }
    store.selectColumn(col);
    drag = { kind: 'col', start: col };
  } else if (handle.classList.contains('sg-rowheader')) {
    const row = Number(handle.dataset.row);
    if (shift) {
      // Extend whole rows from the current selection's row span.
      const r = range.value;
      store.setRange(
        Math.min(r.top, row), 0,
        Math.max(r.bottom, row), sheet.value.colCount - 1,
      );
      return;
    }
    store.selectRow(row);
    drag = { kind: 'row', start: row };
  }
  window.addEventListener('mousemove', onWindowMouseMove);
  window.addEventListener('mouseup', onWindowMouseUp);
}

function onWindowMouseMove(event) {
  if (!drag) return;
  if (!drag.moved && Math.hypot(event.clientX - drag.originX, event.clientY - drag.originY) > 3) {
    drag.moved = true;
  }
  // Edge auto-scroll: without it the rendered window would lag behind a
  // drag that leaves the buffer zone, freezing the selection.
  const vp = viewport.value;
  if (vp) {
    const rect = vp.getBoundingClientRect();
    const EDGE = 28;
    if (event.clientY < rect.top + EDGE) vp.scrollTop -= 14;
    else if (event.clientY > rect.bottom - EDGE) vp.scrollTop += 14;
    if (event.clientX < rect.left + EDGE) vp.scrollLeft -= 24;
    else if (event.clientX > rect.right - EDGE) vp.scrollLeft += 24;
  }
  const target = document.elementFromPoint(event.clientX, event.clientY);
  if (!target) return;
  if (drag.kind === 'cell') {
    const cell = target.closest('.sg-cell');
    if (cell) {
      store.setFocusCell(Number(cell.dataset.row), Number(cell.dataset.col));
    }
  } else if (drag.kind === 'row') {
    const header = target.closest('.sg-rowheader');
    if (header) {
      const row = Number(header.dataset.row);
      store.setRange(
        Math.min(drag.start, row), 0,
        Math.max(drag.start, row), sheet.value.colCount - 1,
      );
    }
  } else {
    const header = target.closest('.sg-colheader');
    if (header) {
      const col = Number(header.dataset.col);
      store.setRange(
        0, Math.min(drag.start, col),
        sheet.value.rowCount - 1, Math.max(drag.start, col),
      );
    }
  }
}

function onWindowMouseUp() {
  drag = null;
  window.removeEventListener('mousemove', onWindowMouseMove);
  window.removeEventListener('mouseup', onWindowMouseUp);
}

// --- context menu -----------------------------------------------------

function closeCtxMenu() {
  ctxMenu.value.show = false;
}

function onContextMenu(event) {
  event.preventDefault();
  // Right-click on an unselected cell selects it first (Excel behaviour).
  const cell = event.target.closest('.sg-cell');
  if (cell) {
    const row = Number(cell.dataset.row);
    const col = Number(cell.dataset.col);
    if (!isCellInRange(range.value, row, col)) store.selectCell(row, col);
  }
  const margin = 8;
  ctxMenu.value = {
    show: true,
    x: Math.max(margin, Math.min(event.clientX, window.innerWidth - 260)),
    y: Math.max(margin, Math.min(event.clientY, window.innerHeight - 380)),
  };
}

function onCtxAction(id) {
  switch (id) {
    case 'copy': store.copySelection(); break;
    case 'copyRef': store.copySelectionReference(); break;
    case 'cut': store.cutSelection(); break;
    case 'paste': store.pasteFromClipboard(); break;
    case 'delete': store.deleteSelection(); break;
    case 'rowAbove': store.insertRowAbove(); break;
    case 'rowBelow': store.insertRowBelow(); break;
    case 'colLeft': store.insertColumnLeft(); break;
    case 'colRight': store.insertColumnRight(); break;
    case 'cloneRowsDown': store.cloneRowsDown(); break;
    case 'cloneColsLeft': store.cloneColsLeft(); break;
    case 'deleteRows': store.deleteSelectedRows(); break;
    case 'deleteCols': store.deleteSelectedColumns(); break;
    case 'bold': store.toggleBold(); break;
    case 'italic': store.toggleItalic(); break;
    case 'underline': store.toggleUnderline(); break;
    case 'setLink': {
      // Pre-fill the prompt with the focus cell's current link so it
      // can be edited in place instead of retyped from scratch.
      const current = cellAt(selection.focus.row, selection.focus.col)?.style?.link ?? '';
      const href = window.prompt(
        'Link to (https://… URL, mailto:… or #Sheet1!A1 anchor):',
        current,
      );
      if (href !== null) {
        try { store.setSelectionLink(href.trim() === '' ? null : href); } catch { /* invalid: ignore */ }
      }
      break;
    }
    case 'clearLink': store.setSelectionLink(null); break;
    /* istanbul ignore next -- unreachable: actions come from the template */
    default: break;
  }
  closeCtxMenu();
}

function onDocumentPointerDown(event) {
  if (ctxMenu.value.show && !event.target.closest('.sg-ctx')) closeCtxMenu();
  if (
    filterMenu.value &&
    !event.target.closest('.sg-filter-menu') &&
    !event.target.closest('.sg-filter-btn')
  ) closeFilterMenu();
}

// --- column filter & sort menu ---------------------------------------
// Opened from the funnel button in a column header. Checkboxes apply
// live (every toggle recomputes the hidden-row set in the store); the
// sort items reorder the data rows once and close the menu. The popup
// is viewport-fixed like the context menu, so it closes on scroll.
const filterMenu = ref(null); // { col, x, y, values, hasBlanks, selected:Set }

function closeFilterMenu() {
  filterMenu.value = null;
}

function openFilterMenu(col, event) {
  const { values, hasBlanks } = columnValues(sheet.value, col);
  const f = activeFilter.value;
  // No filter yet → everything checked (the neutral starting state);
  // re-opening an active filter restores its exact selection.
  const selected = f && f.col === col ? new Set(f.values) : new Set(values);
  const rect = event.currentTarget.getBoundingClientRect();
  filterMenu.value = {
    col,
    x: Math.min(Math.max(8, rect.left - 90), window.innerWidth - 236),
    y: Math.min(rect.bottom + 4, Math.max(8, window.innerHeight - 430)),
    values,
    hasBlanks,
    selected,
  };
}

function toggleFilterValue(v) {
  const m = filterMenu.value;
  if (!m) return;
  if (m.selected.has(v)) m.selected.delete(v);
  else m.selected.add(v);
  store.setColumnFilter(m.col, [...m.selected]);
}

function setFilterAll(on) {
  const m = filterMenu.value;
  if (!m) return;
  m.selected = new Set(on ? m.values : []);
  if (on && m.hasBlanks) m.selected.add('');
  store.setColumnFilter(m.col, [...m.selected]);
}

function clearFilterCol() {
  if (!filterMenu.value) return;
  store.clearColumnFilter();
  closeFilterMenu();
}

function sortFromMenu(dir) {
  const m = filterMenu.value;
  if (!m) return;
  store.sortColumn(m.col, dir);
  closeFilterMenu();
}

// --- keyboard ---------------------------------------------------------

function ensureActiveVisible() {
  const vp = viewport.value;
  if (!vp) return;
  const { row, col } = selection.focus;
  const left = HEADER_W + colLeft(col);
  const top = HEADER_H + rowTop(row);
  const w = colWidth(sheet.value, col);
  const h = rowHeight(sheet.value, row);
  if (left + w > vp.scrollLeft + vp.clientWidth) {
    vp.scrollLeft = left + w - vp.clientWidth;
  } else if (left < vp.scrollLeft + HEADER_W) {
    vp.scrollLeft = Math.max(0, left - HEADER_W);
  }
  if (top + h > vp.scrollTop + vp.clientHeight) {
    vp.scrollTop = top + h - vp.clientHeight;
  } else if (top < vp.scrollTop + HEADER_H) {
    vp.scrollTop = Math.max(0, top - HEADER_H);
  }
}

// --- header drag-resize ------------------------------------------------
// Dragging a handle at the edge of a header previews a blue guide line;
// releasing commits the new size to the store (clamped + rounded there).
// A click without movement (< 3px) never resizes, so plain header
// selection keeps working through the handle.
const resize = ref(null);
// transient: { kind: 'col'|'row', index, origin, startPos, px, moved }

const resizeLineStyle = computed(() => {
  const r = resize.value;
  if (!r) return null;
  if (r.kind === 'col') {
    return {
      left: `${HEADER_W + colOffsets.value[r.index] + r.px - 1}px`,
      top: 0,
      height: '100%',
      width: '2px',
    };
  }
  return {
    top: `${HEADER_H + rowOffsets.value[r.index] + r.px - 1}px`,
    left: 0,
    width: '100%',
    height: '2px',
  };
});

function startResize(event, kind, index) {
  if (event.button !== 0) return;
  event.preventDefault();
  event.stopPropagation(); // don't start a header selection drag
  const isCol = kind === 'col';
  resize.value = {
    kind,
    index,
    origin: isCol ? colWidth(sheet.value, index) : rowHeight(sheet.value, index),
    startPos: isCol ? event.clientX : event.clientY,
    px: isCol ? colWidth(sheet.value, index) : rowHeight(sheet.value, index),
    moved: false,
  };
  document.body.classList.add(isCol ? 'is-resizing-col' : 'is-resizing-row');
  window.addEventListener('mousemove', onResizeMove);
  window.addEventListener('mouseup', onResizeEnd);
}

function onResizeMove(event) {
  const r = resize.value;
  if (!r) return;
  const pos = r.kind === 'col' ? event.clientX : event.clientY;
  const delta = pos - r.startPos;
  if (Math.abs(delta) > 2) r.moved = true;
  const min = r.kind === 'col' ? MIN_COL_WIDTH : MIN_ROW_HEIGHT;
  const max = r.kind === 'col' ? MAX_COL_WIDTH : MAX_ROW_HEIGHT;
  r.px = Math.min(max, Math.max(min, r.origin + delta));
}

function onResizeEnd() {
  const r = resize.value;
  window.removeEventListener('mousemove', onResizeMove);
  window.removeEventListener('mouseup', onResizeEnd);
  document.body.classList.remove('is-resizing-col', 'is-resizing-row');
  resize.value = null;
  if (!r || !r.moved) return;
  if (r.kind === 'col') store.setColumnWidth(r.index, r.px);
  else store.setRowHeightAction(r.index, r.px);
}

// Double-click on a handle: Excel-style fit. Columns measure the widest
// value with a hidden probe span (cells never wrap, so one line suffices);
// rows reset to the default height since single-line content has nothing
// extra to fit.
const CELL_PADDING_X = 19; // 2 * 0.5rem padding + 1px border + slack
const DEFAULT_ROW_H = 24;
let measureProbe = null;

function autoFitColumn(col) {
  const vp = viewport.value;
  let width = MIN_COL_WIDTH;
  if (vp) {
    if (!measureProbe) {
      measureProbe = document.createElement('span');
      measureProbe.style.cssText =
        'position:absolute;visibility:hidden;white-space:pre;pointer-events:none;';
      vp.appendChild(measureProbe);
    }
    const cs = getComputedStyle(vp);
    measureProbe.style.fontFamily = cs.fontFamily;
    measureProbe.style.fontSize = cs.fontSize;
    measureProbe.style.fontWeight = cs.fontWeight;
    measureProbe.style.fontStyle = cs.fontStyle;
    measureProbe.style.letterSpacing = cs.letterSpacing;
    for (let row = 0; row < sheet.value.rowCount; row++) {
      const text = cellText(row, col);
      if (!text) continue;
      measureProbe.textContent = String(text);
      width = Math.max(width, Math.ceil(measureProbe.offsetWidth) + CELL_PADDING_X);
    }
  }
  store.setColumnWidth(col, width);
}

function autoFitRow(row) {
  store.setRowHeightAction(row, DEFAULT_ROW_H);
}

function onGlobalKeydown(event) {
  if (editing.value) return; // the editor input handles its own keys
  const target = event.target;
  if (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target.isContentEditable
  ) {
    return;
  }

  const mod = event.ctrlKey || event.metaKey;
  if (mod) {
    switch (event.key.toLowerCase()) {
      case 'z': event.preventDefault(); if (event.shiftKey) store.redo(); else store.undo(); break;
      case 'y': event.preventDefault(); store.redo(); break;
      case 'c': event.preventDefault(); store.copySelection(); break;
      case 'x': event.preventDefault(); store.cutSelection(); break;
      case 'v': event.preventDefault(); store.pasteFromClipboard(); break;
      case 'b': event.preventDefault(); store.toggleBold(); break;
      case 'i': event.preventDefault(); store.toggleItalic(); break;
      case 'u': event.preventDefault(); store.toggleUnderline(); break;
      case 'a': event.preventDefault(); store.selectAll(); break;
      case 's': event.preventDefault(); store.saveWorkbookFile(); break;
      case 'o':
        event.preventDefault();
        if (event.shiftKey) store.openWorkbookDialog();
        else store.importCsvDialog();
        break;
      // Number-row inserts: Ctrl+8 row above, Ctrl+2 row below,
      // Ctrl+4 col left, Ctrl+6 col right.
      case '8': event.preventDefault(); store.insertRowAbove(); break;
      case '2': event.preventDefault(); store.insertRowBelow(); break;
      case '4': event.preventDefault(); store.insertColumnLeft(); break;
      case '6': event.preventDefault(); store.insertColumnRight(); break;
      // Ctrl+Arrow: move the selected row(s)/column(s) — swap them with the
      // neighbouring band in that direction; the selection follows.
      case 'arrowup': event.preventDefault(); store.moveRowUp(); ensureActiveVisible(); break;
      case 'arrowdown': event.preventDefault(); store.moveRowDown(); ensureActiveVisible(); break;
      case 'arrowleft': event.preventDefault(); store.moveColumnLeft(); ensureActiveVisible(); break;
      case 'arrowright': event.preventDefault(); store.moveColumnRight(); ensureActiveVisible(); break;
      case 'pagedown':
      case 'pageup': {
        // Excel muscle memory: Ctrl+PageDown/PageUp switches worksheet tabs.
        event.preventDefault();
        const ids = sheets.value.map((s) => s.id);
        const i = ids.indexOf(activeId.value);
        const next = event.key.toLowerCase() === 'pagedown' ? i + 1 : i - 1;
        if (i >= 0 && next >= 0 && next < ids.length) {
          store.setActiveSheet(ids[next]);
        }
        break;
      }
      /* istanbul ignore next -- unreachable: keys are checked above */
      default: break;
    }
    return;
  }

  // Alt+Shift+ArrowDown clones the selected row(s) down;
  // Alt+Shift+ArrowLeft clones the selected column(s) left.
  if (event.altKey && event.shiftKey) {
    if (event.key === 'ArrowDown') {
      event.preventDefault(); store.cloneRowsDown(); return;
    }
    if (event.key === 'ArrowLeft') {
      event.preventDefault(); store.cloneColsLeft(); return;
    }
  }

  const { row, col } = selection.focus;
  switch (event.key) {
    case 'ArrowUp':
      event.preventDefault(); store.moveActive(-1, 0, event.shiftKey);
      ensureActiveVisible(); return;
    case 'ArrowDown':
      event.preventDefault(); store.moveActive(1, 0, event.shiftKey);
      ensureActiveVisible(); return;
    case 'ArrowLeft':
      event.preventDefault(); store.moveActive(0, -1, event.shiftKey);
      ensureActiveVisible(); return;
    case 'ArrowRight':
      event.preventDefault(); store.moveActive(0, 1, event.shiftKey);
      ensureActiveVisible(); return;
    case 'Tab':
      event.preventDefault(); store.moveActive(0, event.shiftKey ? -1 : 1);
      ensureActiveVisible(); return;
    case 'Enter':
    case 'F2':
      event.preventDefault(); store.beginEditing(row, col); return;
    case 'Delete':
    case 'Backspace':
      event.preventDefault(); store.deleteSelection(); return;
    /* istanbul ignore next -- unreachable: keys are checked above */
    default: break;
  }

  // Any other single printable character starts editing the focused
  // cell, seeded with that character (Excel behaviour).
  if (event.key.length === 1 && !event.altKey) {
    event.preventDefault();
    store.beginEditing(row, col, event.key);
  }
}

// --- lifecycle ---------------------------------------------------------

onMounted(() => {
  window.addEventListener('keydown', onGlobalKeydown);
  document.addEventListener('pointerdown', onDocumentPointerDown);
  window.addEventListener('resize', closeCtxMenu);
  const vp = viewport.value;
  if (vp) {
    viewW.value = vp.clientWidth;
    viewH.value = vp.clientHeight;
    viewObserver = new ResizeObserver(() => {
      viewW.value = vp.clientWidth;
      viewH.value = vp.clientHeight;
    });
    viewObserver.observe(vp);
  }
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onGlobalKeydown);
  document.removeEventListener('pointerdown', onDocumentPointerDown);
  window.removeEventListener('resize', closeCtxMenu);
  onWindowMouseUp();
  onResizeEnd();
  if (scrollFrame !== null) cancelAnimationFrame(scrollFrame);
  if (viewObserver) viewObserver.disconnect();
});
</script>

<template>
  <div ref="viewport" class="sg-viewport" @scroll="onViewportScroll">
    <div
      class="sg-canvas"
      :style="{ gridTemplateColumns: gridCols, gridTemplateRows: gridRows }"
      @mousedown="onMouseDown"
      @contextmenu="onContextMenu"
    >
      <div class="sg-corner"></div>

      <!-- column headers (A, B, ...) — only the visible window -->
      <div
        v-for="c in colRange.end - colRange.start"
        :key="'col-' + colAt(c - 1)"
        class="sg-colheader"
        :class="{ 'is-selected': isColSelected(colAt(c - 1)) }"
        :data-col="colAt(c - 1)"
        :style="{ gridRow: 1, gridColumn: c + 2 }"
      ><span class="sg-colheader__label">{{ colLabel(colAt(c - 1)) }}</span
        ><span
          v-if="activeSort && activeSort.col === colAt(c - 1)"
          class="sg-colheader__sort"
          :title="'Sorted ' + (activeSort.dir === 'asc' ? 'ascending' : 'descending')"
          >{{ activeSort.dir === 'asc' ? '▲' : '▼' }}</span
        >
        <button
          type="button"
          class="sg-filter-btn"
          :class="{
            'is-active':
              (activeFilter && activeFilter.col === colAt(c - 1)) ||
              (filterMenu && filterMenu.col === colAt(c - 1)),
          }"
          :title="'Filter & sort column ' + colLabel(colAt(c - 1))"
          @mousedown.stop
          @pointerdown.stop
          @click.stop="openFilterMenu(colAt(c - 1), $event)"
        >&#9660;</button>
        <span
          class="sg-resize-handle sg-resize-handle--col"
          @mousedown="startResize($event, 'col', colAt(c - 1))"
          @dblclick="autoFitColumn(colAt(c - 1))"
        ></span>
      </div>

      <!-- row header + cells — only the visible window -->
      <template v-for="i in rowRange.end - rowRange.start" :key="'row-' + rowAt(i - 1)">
        <div
          class="sg-rowheader"
          :class="{ 'is-selected': isRowSelected(rowAt(i - 1)) }"
          :data-row="rowAt(i - 1)"
          :style="{ gridRow: i + 2, gridColumn: 1 }"
        >{{ rowAt(i - 1) + 1 }}
          <span
            class="sg-resize-handle sg-resize-handle--row"
            @mousedown="startResize($event, 'row', rowAt(i - 1))"
            @dblclick="autoFitRow(rowAt(i - 1))"
          ></span>
        </div>
        <div
          v-for="j in colRange.end - colRange.start"
          :key="'cell-' + rowAt(i - 1) + '-' + colAt(j - 1)"
          :class="cellClass(rowAt(i - 1), colAt(j - 1))"
          :data-row="rowAt(i - 1)"
          :data-col="colAt(j - 1)"
          :title="cellTitle(rowAt(i - 1), colAt(j - 1))"
          :style="[{ gridRow: i + 2, gridColumn: j + 2 }, cellStyle(rowAt(i - 1), colAt(j - 1))]"
          @dblclick="onCellDblClick(rowAt(i - 1), colAt(j - 1))"
        >
          <span
            v-if="!(editing && editing.row === rowAt(i - 1) && editing.col === colAt(j - 1))"
            class="sg-cell__text"
            :style="textStyle(rowAt(i - 1), colAt(j - 1))"
          >{{ cellText(rowAt(i - 1), colAt(j - 1)) }}</span>
        </div>
      </template>

      <!-- live guide line while drag-resizing a column/row -->
      <div v-if="resize" class="sg-resize-line" :style="resizeLineStyle"></div>

      <!-- single in-cell editor overlaying the edited cell -->
      <input
        v-if="editing"
        ref="editInput"
        class="sg-editor"
        :style="editorStyle"
        :value="editing.value"
        spellcheck="false"
        @input="onEditInput"
        @keydown="onEditKeydown"
        @blur="commitEdit"
      />
    </div>

    <!-- filter & sort menu (fixed positioned, outside the scroll container) -->
    <div
      v-if="filterMenu"
      class="sg-filter-menu"
      :style="{ left: filterMenu.x + 'px', top: filterMenu.y + 'px' }"
      @mousedown.stop
      @pointerdown.stop
    >
      <div class="sg-filter-menu__title">
        Filter by {{ colLabel(filterMenu.col) }}
      </div>
      <button
        type="button"
        class="sg-filter-menu__item"
        @click="sortFromMenu('asc')"
      >
        Sort A → Z
      </button>
      <button
        type="button"
        class="sg-filter-menu__item"
        @click="sortFromMenu('desc')"
      >
        Sort Z → A
      </button>
      <button
        type="button"
        class="sg-filter-menu__item"
        :disabled="!activeSort"
        @click="store.clearSortSpec()"
      >
        Clear sort
      </button>
      <div class="sg-ctx__divider"></div>
      <label class="sg-filter-menu__check sg-filter-menu__all">
        <input
          type="checkbox"
          :checked="
            filterMenu.selected.size ===
            filterMenu.values.length + (filterMenu.hasBlanks ? 1 : 0)
          "
          @change="setFilterAll($event.target.checked)"
        />
        Select All
      </label>
      <div class="sg-filter-menu__list">
        <label
          v-for="v in filterMenu.values"
          :key="'fv-' + v"
          class="sg-filter-menu__check"
          :title="String(v)"
        >
          <input
            type="checkbox"
            :checked="filterMenu.selected.has(v)"
            @change="toggleFilterValue(v)"
          />
          <span>{{ v }}</span>
        </label>
        <label
          v-if="filterMenu.hasBlanks"
          class="sg-filter-menu__check sg-filter-menu__blanks"
        >
          <input
            type="checkbox"
            :checked="filterMenu.selected.has('')"
            @change="toggleFilterValue('')"
          />
          <span>(Blanks)</span>
        </label>
      </div>
      <button
        type="button"
        class="sg-filter-menu__item"
        :disabled="!activeFilter"
        @click="clearFilterCol"
      >
        Clear filter
      </button>
    </div>

    <!-- context menu (fixed positioned, outside the scroll container) -->
    <div
      v-if="ctxMenu.show"
      class="sg-ctx"
      :style="{ left: ctxMenu.x + 'px', top: ctxMenu.y + 'px' }"
      @pointerdown.stop
    >
      <button type="button" class="sg-ctx__item" @click="onCtxAction('copy')">
        <span>Copy</span><kbd>Ctrl+C</kbd>
      </button>
      <button type="button" class="sg-ctx__item" @click="onCtxAction('cut')">
        <span>Cut</span><kbd>Ctrl+X</kbd>
      </button>
      <button type="button" class="sg-ctx__item" @click="onCtxAction('paste')">
        <span>Paste</span><kbd>Ctrl+V</kbd>
      </button>
      <button type="button" class="sg-ctx__item" @click="onCtxAction('copyRef')">
        <span>Copy reference</span>
      </button>
      <div class="sg-ctx__divider"></div>
      <button type="button" class="sg-ctx__item" @click="onCtxAction('rowAbove')">
        <span>Insert row above</span><kbd>Ctrl+8</kbd>
      </button>
      <button type="button" class="sg-ctx__item" @click="onCtxAction('rowBelow')">
        <span>Insert row below</span><kbd>Ctrl+2</kbd>
      </button>
      <button type="button" class="sg-ctx__item" @click="onCtxAction('colLeft')">
        <span>Insert column left</span><kbd>Ctrl+4</kbd>
      </button>
      <button type="button" class="sg-ctx__item" @click="onCtxAction('colRight')">
        <span>Insert column right</span><kbd>Ctrl+6</kbd>
      </button>
      <button type="button" class="sg-ctx__item" @click="onCtxAction('cloneRowsDown')">
        <span>Clone row(s) down</span><kbd>Alt+Shift+↓</kbd>
      </button>
      <button type="button" class="sg-ctx__item" @click="onCtxAction('cloneColsLeft')">
        <span>Clone column(s) left</span><kbd>Alt+Shift+←</kbd>
      </button>
      <div class="sg-ctx__divider"></div>
      <button type="button" class="sg-ctx__item" @click="onCtxAction('delete')">
        <span>Clear contents</span><kbd>Del</kbd>
      </button>
      <button type="button" class="sg-ctx__item" @click="onCtxAction('deleteRows')">
        <span>Delete selected rows</span>
      </button>
      <button type="button" class="sg-ctx__item" @click="onCtxAction('deleteCols')">
        <span>Delete selected columns</span>
      </button>
      <div class="sg-ctx__divider"></div>
      <button type="button" class="sg-ctx__item" @click="onCtxAction('bold')">
        <span>Bold</span><kbd>Ctrl+B</kbd>
      </button>
      <button type="button" class="sg-ctx__item" @click="onCtxAction('italic')">
        <span>Italic</span><kbd>Ctrl+I</kbd>
      </button>
      <button type="button" class="sg-ctx__item" @click="onCtxAction('underline')">
        <span>Underline</span><kbd>Ctrl+U</kbd>
      </button>
      <div class="sg-ctx__divider"></div>
      <button type="button" class="sg-ctx__item" @click="onCtxAction('setLink')">
        <span>Link cell…</span>
      </button>
      <button type="button" class="sg-ctx__item" @click="onCtxAction('clearLink')">
        <span>Remove link</span>
      </button>
    </div>
  </div>
</template>
