/**
 * state/persistence.js
 *
 * localStorage-backed save/load with validation.
 * Kept isolated from the store so the storage backend could later be
 * swapped (IndexedDB, server sync, ...) without touching app logic.
 */
import { normalizeLibrary, makeScript } from '../core/scriptLibrary.js';
import { sanitizeWidgets } from '../core/dashboard.js';

const STORAGE_KEY = 'vue-spreadsheet:workbook:v2';
const LEGACY_SHEET_KEY = 'vue-spreadsheet:workbook:v1'; // single-sheet format

/** Validate + clean one saved sheet record; null when unusable. */
function sanitizeSheet(data) {
  if (
    typeof data !== 'object' || data === null ||
    !Number.isInteger(data.rowCount) || !Number.isInteger(data.colCount) ||
    data.rowCount < 1 || data.colCount < 1 ||
    typeof data.cells !== 'object' || data.cells === null
  ) {
    return null;
  }
  // Defensive: keep only well-formed cells that are inside the bounds.
  const cells = {};
  for (const [key, cell] of Object.entries(data.cells)) {
    const [r, c] = key.split(':').map(Number);
    if (
      Number.isInteger(r) && Number.isInteger(c) &&
      r >= 0 && r < data.rowCount && c >= 0 && c < data.colCount &&
      cell && typeof cell.value === 'string'
    ) {
      cells[key] = { value: cell.value, style: { ...(cell.style ?? {}) } };
    }
  }
  // Custom row/column sizes: sparse arrays of positive pixel heights/widths.
  const colWidths = sanitizeSizes(data.colWidths, data.colCount);
  const rowHeights = sanitizeSizes(data.rowHeights, data.rowCount);
  const name = typeof data.name === 'string' && data.name.trim() ? data.name.trim() : null;
  const sheet = { name, rowCount: data.rowCount, colCount: data.colCount, cells, colWidths, rowHeights };
  if (data.type === 'dashboard') {
    sheet.type = 'dashboard';
    // Sanitize so hand-edited or corrupted storage can't inject junk
    // widgets (rehydrateSheet sanitizes again; cheap and idempotent).
    sheet.widgets = sanitizeWidgets(data.widgets);
  }
  return sheet;
}

/** Keep only well-formed positive pixel sizes within the bounds (sparse). */
function sanitizeSizes(list, len) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (let i = 0; i < Math.min(list.length, len); i++) {
    const v = list[i];
    if (Number.isFinite(v) && v > 0) out[i] = Math.round(v);
  }
  return out;
}

/** Save the whole workbook (sheet ids are ephemeral, so they are dropped). */
export function saveWorkbook(book) {
  try {
    const activeIndex = Math.max(0, book.sheets.findIndex((s) => s.id === book.activeId));
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      activeIndex,
      sheets: book.sheets.map((s) => ({
        name: s.name,
        rowCount: s.rowCount,
        colCount: s.colCount,
        cells: s.cells,
        colWidths: s.colWidths ?? [],
        rowHeights: s.rowHeights ?? [],
        ...(s.type === 'dashboard' ? { type: 'dashboard', widgets: s.widgets ?? [] } : {}),
      })),
    }));
    return true;
  } catch {
    return false;
  }
}

/**
 * Load the workbook, or null when nothing valid was saved.
 * Transparently migrates the legacy single-sheet key ('…:workbook:v1')
 * into a one-sheet workbook.
 */
export function loadWorkbook() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (typeof raw === 'string' && raw !== '') {
      const data = JSON.parse(raw);
      if (typeof data === 'object' && data !== null && Array.isArray(data.sheets)) {
        const sheets = data.sheets.map(sanitizeSheet).filter(Boolean);
        if (sheets.length) {
          const activeIndex = Number.isInteger(data.activeIndex) ?
            Math.min(Math.max(data.activeIndex, 0), sheets.length - 1) : 0;
          return { sheets, activeIndex };
        }
      }
    }
    // Legacy migration: v1 stored a bare single sheet.
    const legacy = localStorage.getItem(LEGACY_SHEET_KEY);
    if (typeof legacy === 'string' && legacy !== '') {
      const sheet = sanitizeSheet(JSON.parse(legacy));
      localStorage.removeItem(LEGACY_SHEET_KEY); // superseded — drop it
      if (sheet) return { sheets: [sheet], activeIndex: 0 };
    }
    return null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Script library (persisted separately from the workbook)              */
/* ------------------------------------------------------------------ */

const SCRIPT_KEY = 'vue-spreadsheet:scripts:v2';
const LEGACY_SCRIPT_KEY = 'vue-spreadsheet:script:v1'; // single-source format

/** Remember the whole script library (tabs + sources + active tab). */
export function saveScripts(library) {
  try {
    localStorage.setItem(SCRIPT_KEY, JSON.stringify(library));
    // The legacy single-script key is superseded — drop it once migrated.
    localStorage.removeItem(LEGACY_SCRIPT_KEY);
    return true;
  } catch {
    return false;
  }
}

/**
 * Load the script library, or null when nothing valid was saved.
 * Transparently migrates the legacy single-script key ('…:script:v1',
 * a bare source string) into a one-tab library.
 */
export function loadScripts() {
  try {
    const raw = localStorage.getItem(SCRIPT_KEY);
    if (typeof raw === 'string' && raw !== '') {
      const library = normalizeLibrary(JSON.parse(raw));
      if (library) return library;
    }
    const legacy = localStorage.getItem(LEGACY_SCRIPT_KEY);
    if (typeof legacy === 'string' && legacy !== '') {
      // Legacy format: the value is a RAW source string (the old
      // saveScriptSource stored String(source), not JSON).
      const script = makeScript('Script 1', legacy);
      localStorage.removeItem(LEGACY_SCRIPT_KEY); // superseded — drop it
      return { scripts: [script], activeId: script.id };
    }
    return null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* UI layout preferences (panel widths, …)                              */
/* ------------------------------------------------------------------ */

const UI_KEY = 'vue-spreadsheet:ui:v1';

/** Read the UI preferences object (always returns a plain object). */
function loadUiPrefs() {
  try {
    const data = JSON.parse(localStorage.getItem(UI_KEY));
    return typeof data === 'object' && data !== null ? data : {};
  } catch {
    return {};
  }
}

function saveUiPrefs(prefs) {
  try {
    localStorage.setItem(UI_KEY, JSON.stringify(prefs));
    return true;
  } catch {
    return false;
  }
}

/** Remember the script panel width (px). Only sane integers are stored. */
export function saveScriptPanelWidth(px) {
  if (!Number.isFinite(px)) return false;
  return saveUiPrefs({ ...loadUiPrefs(), scriptPanelWidth: Math.round(px) });
}

/** Saved script panel width in px, or null when nothing valid was saved. */
export function loadScriptPanelWidth() {
  const px = loadUiPrefs().scriptPanelWidth;
  if (!Number.isFinite(px) || px < 260 || px > 1600) return null;
  return Math.round(px);
}

export function clearWorkbook() {
  try {
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(LEGACY_SHEET_KEY);
  } catch {
    /* ignore */
  }
}
