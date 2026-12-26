/**
 * core/dashboard.js
 *
 * HTML dashboard sheets: a sheet whose content is a list of positioned
 * widgets instead of a cell grid. The grid shape stays (rowCount/colCount/
 * cells exist but are unused — a dashboard is 1x1), so every workbook
 * helper keeps working; `type: 'dashboard'` + `widgets` mark it special.
 *
 * Widget shape:
 *   { id, type, x, y, w, h, ...typeConfig }
 *
 *   - x, y, w, h are grid units: the surface is DASH_COLS columns wide,
 *     each row unit is DASH_ROW_PX pixels tall. x+w is clamped to 12.
 *   - type is one of WIDGET_TYPES; the rest of the fields are that
 *     widget's config (see defaultWidget).
 *
 * Bindings (table/chart widgets) reference a grid sheet by NAME plus an
 * A1-style range: { sheet: 'Enrollment__c', range: 'A1:D13' }. The first
 * row of the range is treated as the header row.
 *
 * Controls (input/select widgets) are named slots a dashboard script can
 * read and write: { control: 'statusFilter' }. Scripts receive a `controls`
 * object; writes come back as `controlUpdates` on the script result.
 *
 * Everything here is pure — no Vue, no DOM — so it is unit-tested with
 * node --test like the rest of core/.
 */
import { makeSheet, uniqueSheetName } from './workbook.js';
import { parseRangeRef } from './cellRef.js';

/** Dashboard layout grid: columns across the surface. */
export const DASH_COLS = 12;
/** Pixel height of one row unit. */
export const DASH_ROW_PX = 36;
/** Smallest widget size, in grid units. */
export const DASH_MIN_W = 2;
export const DASH_MIN_H = 2;

export const WIDGET_TYPES = ['text', 'table', 'chart', 'input', 'select', 'checkbox', 'button'];

/** Standard HTML input types the input widget can render. */
export const INPUT_TYPES = [
  'text', 'number', 'email', 'password', 'url', 'tel',
  'search', 'date', 'time', 'datetime-local', 'color',
];

export const isDashboard = (sheet) => sheet?.type === 'dashboard';

/** Default config per widget type (merged under id/type/x/y/w/h). */
export function defaultWidget(type) {
  switch (type) {
    case 'text':
      return { text: '# Dashboard\nEdit me in the Widgets JSON below.' };
    case 'table':
      return { title: '', binding: { sheet: '', range: '' } };
    case 'chart':
      return { title: '', chartType: 'bar', binding: { sheet: '', range: '' }, control: '' };
    case 'input':
      return { label: '', control: '', placeholder: '', value: '', inputType: 'text', binding: { sheet: '', range: '' } };
    case 'select':
      return { label: '', control: '', options: [], value: '', binding: { sheet: '', range: '' } };
    case 'checkbox':
      // Checked/unchecked are free-form strings (defaults 'true'/'false')
      // so a checkbox can drive 1/0, yes/no, on/off… cell values too.
      return {
        label: '', control: '',
        checkedValue: 'true', uncheckedValue: 'false',
        value: '', binding: { sheet: '', range: '' },
      };
    case 'button':
      return { label: 'Run', script: '', targetSheet: '' };
    default:
      return {};
  }
}

let nextWidgetNum = 1;

/**
 * Push the id counter past every `wN` in `ids` so freshly generated ids
 * can never collide with ids that came from persisted data (loaded
 * workbooks / localStorage restore restart the module counter at 1 while
 * the saved widgets keep their old w1…wN ids).
 */
function seedWidgetCounter(ids) {
  for (const id of ids) {
    const m = typeof id === 'string' && /^w(\d+)$/.exec(id);
    if (m) nextWidgetNum = Math.max(nextWidgetNum, Number(m[1]) + 1);
  }
}

/** Fresh id from the counter, skipping anything in `taken` (a Set). */
function freshWidgetId(taken = null) {
  let id;
  do { id = `w${nextWidgetNum++}`; } while (taken && taken.has(id));
  return id;
}

/** Build one widget record with sane defaults. */
export function makeWidget(type, opts = {}) {
  const t = WIDGET_TYPES.includes(type) ? type : 'text';
  return {
    id: `w${nextWidgetNum++}`,
    type: t,
    x: 0, y: 0, w: 6, h: 4,
    ...defaultWidget(t),
    ...opts,
  };
}

/** A new empty dashboard sheet (1x1 grid, no widgets). */
export function makeDashboardSheet(book, name = null) {
  const sheet = makeSheet(uniqueSheetName(book, name ?? 'Dashboard'), 1, 1);
  sheet.type = 'dashboard';
  sheet.widgets = [];
  return sheet;
}

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
const asInt = (v, fallback) => (Number.isInteger(v) ? v : fallback);

/** Clamp a widget's position/size into the layout grid. */
export function clampWidget(w) {
  w.w = clamp(asInt(w.w, DASH_MIN_W), DASH_MIN_W, DASH_COLS);
  w.h = clamp(asInt(w.h, DASH_MIN_H), 1, 200);
  w.x = clamp(asInt(w.x, 0), 0, DASH_COLS - w.w);
  w.y = clamp(asInt(w.y, 0), 0, 100000);
  return w;
}

/** Keep only well-formed widgets; unknown types and junk are dropped. */
export function sanitizeWidgets(list) {
  if (!Array.isArray(list)) return [];
  // Seed the counter from every incoming id first, so regenerated ids for
  // missing/duplicate entries can never collide with ids we are about to
  // keep from this same list.
  seedWidgetCounter(list.map((item) => (item && typeof item === 'object' ? item.id : null)));
  const out = [];
  const seen = new Set();
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const type = WIDGET_TYPES.includes(item.type) ? item.type : null;
    if (!type) continue;
    const id = typeof item.id === 'string' && item.id && !seen.has(item.id) ? item.id : null;
    const w = clampWidget({
      id: id ?? undefined,
      type,
      x: item.x, y: item.y, w: item.w, h: item.h,
      ...defaultWidget(type),
      ...pickConfig(type, item),
    });
    if (!w.id) w.id = freshWidgetId(seen);
    seen.add(w.id);
    out.push(w);
  }
  return out;
}

/** Copy only the known config keys of a widget type out of a raw record. */
function pickConfig(type, item) {
  const keys = Object.keys(defaultWidget(type));
  const out = {};
  for (const k of keys) {
    if (item[k] !== undefined) out[k] = item[k];
  }
  // Normalize the binding object.
  if (out.binding && typeof out.binding === 'object') {
    out.binding = {
      sheet: typeof out.binding.sheet === 'string' ? out.binding.sheet : '',
      range: typeof out.binding.range === 'string' ? out.binding.range : '',
    };
  } else if ('binding' in out) {
    out.binding = { sheet: '', range: '' };
  }
  if (type === 'select' && !Array.isArray(out.options)) out.options = [];
  if (type === 'input' && !INPUT_TYPES.includes(out.inputType)) out.inputType = 'text';
  return out;
}

/** Add a widget to a dashboard sheet and return it (null if not a dashboard). */
export function addWidget(sheet, widget) {
  if (!isDashboard(sheet)) return null;
  const w = clampWidget({ ...widget });
  // Defend against id collisions: the caller may pass an id generated by
  // makeWidget() whose counter was reset (page reload) while the sheet
  // still holds widgets with the same wN ids from persisted data.
  const existing = sheet.widgets ?? [];
  seedWidgetCounter(existing.map((e) => e.id));
  if (!w.id || existing.some((e) => e.id === w.id)) {
    w.id = freshWidgetId(new Set(existing.map((e) => e.id)));
  }
  sheet.widgets = [...existing, w];
  return w;
}

/** Update one widget's fields (shallow merge). Returns the widget or null. */
export function updateWidget(sheet, id, patch) {
  if (!isDashboard(sheet)) return null;
  const list = sheet.widgets ?? [];
  const i = list.findIndex((w) => w.id === id);
  if (i === -1) return null;
  const next = clampWidget({ ...list[i], ...patch, id, type: list[i].type });
  sheet.widgets = list.map((w, j) => (j === i ? next : w));
  return next;
}

/** Remove a widget by id. Returns true when something was removed. */
export function removeWidget(sheet, id) {
  if (!isDashboard(sheet) || !Array.isArray(sheet.widgets)) return false;
  const next = sheet.widgets.filter((w) => w.id !== id);
  if (next.length === sheet.widgets.length) return false;
  sheet.widgets = next;
  return true;
}

/**
 * Rebuild a live sheet record from persisted data (localStorage restore
 * or decoded .vwb file): fresh ids, sanitized grid, and — for dashboard
 * sheets — the widget list. Both store-level load paths go through this
 * so a dashboard can never be silently downgraded to an empty table.
 */
export function rehydrateSheet(rec) {
  const name = typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : 'Sheet';
  const rowCount = Number.isInteger(rec.rowCount) && rec.rowCount >= 1 ? rec.rowCount : 50;
  const colCount = Number.isInteger(rec.colCount) && rec.colCount >= 1 ? rec.colCount : 26;
  const fresh = makeSheet(name, rowCount, colCount);
  fresh.cells = rec.cells && typeof rec.cells === 'object' ? rec.cells : {};
  fresh.colWidths = Array.isArray(rec.colWidths) ? rec.colWidths : [];
  fresh.rowHeights = Array.isArray(rec.rowHeights) ? rec.rowHeights : [];
  if (rec.type === 'dashboard') {
    fresh.type = 'dashboard';
    fresh.widgets = sanitizeWidgets(rec.widgets);
  }
  return fresh;
}

/** Do two grid rects overlap? Rect = { x, y, w, h } in grid units. */
export function widgetsOverlap(a, b) {
  return a.x < b.x + b.w && b.x < a.x + a.w &&
         a.y < b.y + b.h && b.y < a.y + a.h;
}

/**
 * First position (scanning rows top-to-bottom, then columns left-to-
 * right) where a w×h widget does not overlap any existing widget on the
 * sheet. Used by the builder to place new widgets in the first free
 * slot instead of blindly stacking below everything.
 * @returns {{ x: number, y: number }}
 */
export function findFreeSpot(sheet, w, h, maxRow = 1000) {
  const width = clamp(asInt(w, DASH_MIN_W), DASH_MIN_W, DASH_COLS);
  const height = clamp(asInt(h, DASH_MIN_H), 1, 200);
  const list = (isDashboard(sheet) ? sheet.widgets ?? [] : []).map(clampWidget);
  const collides = (x, y) =>
    list.some((o) => widgetsOverlap({ x, y, w: width, h: height }, o));
  for (let y = 0; y <= maxRow; y++) {
    for (let x = 0; x <= DASH_COLS - width; x++) {
      if (!collides(x, y)) return { x, y };
    }
  }
  // Degenerate fallback (maxRow filled): stack below all content.
  const y = list.reduce((max, o) => Math.max(max, o.y + o.h), 0);
  return { x: 0, y };
}

/**
 * Convert a pixel delta into a whole-grid-unit delta, for drag/resize.
 * colW is the pixel width of one grid column on the live surface.
 * Rounds to nearest unit (so drags feel snapped, not drifting).
 */
export function gridDeltaFromPixels(dxPx, dyPx, colW, rowPx) {
  const ux = colW > 0 ? Math.round(dxPx / colW) : 0;
  const uy = rowPx > 0 ? Math.round(dyPx / rowPx) : 0;
  return { dx: Number.isFinite(ux) ? ux : 0, dy: Number.isFinite(uy) ? uy : 0 };
}

/**
 * Write a value into every control widget with the given control name
 * (the live value shown by inputs/selects). Returns how many widgets
 * were updated. NOT undoable — typing into a control must not spam
 * the undo history.
 */
export function writeControlValue(sheet, name, value, sheets = null) {
  if (!isDashboard(sheet) || typeof name !== 'string' || !name) return 0;
  let n = 0;
  for (const w of sheet.widgets ?? []) {
    if ((w.type === 'input' || w.type === 'select' || w.type === 'checkbox') && w.control === name) {
      w.value = value == null ? '' : String(value);
      // Bidirectional cell binding: keep the bound cell in sync.
      if (sheets) setBoundCellValue(w.binding, w.value, sheets);
      n++;
    }
  }
  return n;
}

/**
 * Default value of every named control on a dashboard:
 * { controlName: '' } — inputs/selects start empty; the store merges
 * live values on top.
 */
export function collectControls(sheet, sheets = null) {
  const out = {};
  if (!isDashboard(sheet)) return out;
  for (const w of sheet.widgets ?? []) {
    if ((w.type === 'input' || w.type === 'select' || w.type === 'checkbox' || w.type === 'chart') &&
        typeof w.control === 'string' && w.control.trim()) {
      if (!(w.control in out)) {
        let v = w.value == null ? '' : String(w.value);
        // Bidirectional cell binding: the live cell value wins.
        if (sheets) {
          const bound = resolveCellBinding(w.binding, sheets);
          if (bound) v = String(bound.value ?? '');
        }
        out[w.control] = v;
      }
    }
  }
  return out;
}

/**
 * Resolve a single-cell binding { sheet, cell-range } against a list of
 * sheets. The range must denote exactly one cell ("B2"); ranges like
 * "A1:B2" are rejected so the binding stays unambiguous.
 * @returns {{ sheet: object, row: number, col: number, value: string } | null}
 */
export function resolveCellBinding(binding, sheets) {
  if (!binding || typeof binding !== 'object') return null;
  const { sheet: sheetName, range } = binding;
  if (!sheetName || !range) return null;
  const target = (sheets ?? []).find((s) => s && s.name === sheetName);
  if (!target) return null;
  const r = parseRangeRef(range);
  if (!r || r.top !== r.bottom || r.left !== r.right) return null;
  const cell = target.cells?.[`${r.top}:${r.left}`];
  return { sheet: target, row: r.top, col: r.left, value: cell?.value ?? '' };
}

/**
 * Write `value` into the single cell a control binding points at, growing
 * the target sheet's dimensions when needed. Returns false when the
 * binding is missing/invalid or the target sheet does not exist.
 */
export function setBoundCellValue(binding, value, sheets) {
  const info = resolveCellBinding(binding, sheets);
  if (!info) return false;
  const { sheet, row, col } = info;
  if (row > sheet.rowCount - 1) sheet.rowCount = row + 1;
  if (col > sheet.colCount - 1) sheet.colCount = col + 1;
  const key = `${row}:${col}`;
  if (!sheet.cells[key]) sheet.cells[key] = { value: '', style: {} };
  sheet.cells[key].value = value == null ? '' : String(value);
  return true;
}

/**
 * Resolve a binding { sheet, range } against a list of sheets (any shape
 * with name/rowCount/colCount/cells, reactive or plain).
 * @returns {{ headers: string[], rows: string[][] } | null}
 *   null when the binding is empty, the sheet is missing, or the range
 *   does not parse. Rows are clamped to the sheet's bounds.
 */
export function resolveBinding(binding, sheets) {
  if (!binding || typeof binding !== 'object') return null;
  const { sheet: sheetName, range } = binding;
  if (!sheetName || !range) return null;
  const target = (sheets ?? []).find((s) => s && s.name === sheetName);
  if (!target) return null;
  const r = parseRangeRef(range);
  if (!r) return null;
  const read = (row, col) => target.cells?.[`${row}:${col}`]?.value ?? '';
  const headers = [];
  const rows = [];
  const bottom = Math.min(r.bottom, target.rowCount - 1);
  const right = Math.min(r.right, target.colCount - 1);
  for (let row = r.top; row <= bottom; row++) {
    const line = [];
    for (let col = r.left; col <= right; col++) line.push(read(row, col));
    if (row === r.top) {
      headers.push(...line);
    } else {
      rows.push(line);
    }
  }
  return { headers, rows };
}
