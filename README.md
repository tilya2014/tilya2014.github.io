# Vue Spreadsheet

An Excel-like spreadsheet editor built with **Vue 3** — cell editing, formatting, CSV import/export, undo/redo, and a sandboxed **JavaScript scripting panel**. Deliberately has **no formulas** (all cell values are plain strings) and **no build step** (native ES modules + an import map).

---

## Quick start for AI assistants

Read this file first — it encodes the project's architecture rules and invariants. If you follow them, any change stays consistent with the codebase.

### How to run

There is **no build step**. Any static file server works; the project ships with npm scripts:

```bash
npm start     # http-server on http://127.0.0.1:8000 (opens browser)
npm run serve # alternative: `serve` on the same port
```

ES modules + the import map require an HTTP origin — opening `index.html` via `file://` will **not** work. Node.js is only used to run the dev server; the app itself is pure browser code.

### Golden rules (do not violate)

1. **Components never import from `core/` mutation helpers or `state/`.** Every mutation goes through an action on the `useSpreadsheet()` store, which guarantees undoability and autosave.
2. **`core/` is pure JavaScript** — no Vue imports, no DOM, no `window`. It must run in a Web Worker and be unit-testable.
3. **Vue is loaded via an import map** (`"vue" -> "./vendor/vue.esm-browser.prod.js"`). Never add a bundler, npm dependencies for Vue, or `.vue` single-file components. Components are plain JS modules with a `template` string.
4. **All UI state lives in the store singleton** (`composables/useSpreadsheet.js`). Components are dumb views; `App.js` holds only layout state.
5. **User scripts run in a Web Worker sandbox** with a *copy* of the sheet. Never give user scripts direct access to the live sheet, DOM, or network.

### Non-goals

- No formulas / expression evaluation (by design — values only)
- No backend, no database, no npm runtime dependencies
- No TypeScript, no bundler, no test framework (keep it that way unless asked)

---

## Architecture

Layered, unidirectional data flow. Each layer may only depend on the one below it:

```
index.html                 import map + module entry
  └─ src/main.js           createApp(App).mount('#app')
       └─ App.js           root: layout only (Toolbar / SheetGrid / ScriptPanel / StatusBar)
            ├─ components/      Vue components, template strings, no business logic
            ├─ composables/     store + worker/file/clipboard glue (may use Vue)
            │    ├─ useSpreadsheet.js   ← THE store (singleton via module scope)
            │    ├─ useScriptRunner.js  worker lifecycle + timeout watchdog
            │    ├─ useCsvFile.js       file picker / download
            │    └─ useClipboard.js     async clipboard API + fallback
            ├─ core/            pure domain logic (NO Vue, NO DOM)
            │    ├─ model.js         sheet data structure + structural mutations
            │    ├─ history.js       snapshot-based undo/redo
            │    ├─ selection.js     selection/range math
            │    ├─ cellRef.js       "A1" ⇄ {row, col} conversion
            │    ├─ csv.js           RFC 4180 parse/serialize
            │    ├─ clipboard.js     TSV clipboard text ⇄ grid
            │    ├─ scriptApi.js     sandboxed `sheet` API + script executor
            │    ├─ scriptUtils.js   predefined script utilities (sum, average, …)
            │    ├─ scriptLibrary.js immutable multi-script model (add/rename/remove)
            │    ├─ scriptWorker.js  Web Worker entry point
            │    ├─ formatCode.js    JS code formatter for the script panel
            │    └─ highlight.js     JS syntax highlighter (tokenizer)
            └─ state/
                 └─ persistence.js   localStorage save/load with validation
       └─ tests/         Node-based tests for pure core modules (no browser needed)
            ├─ scriptUtils.test.mjs   run with: node tests/scriptUtils.test.mjs
            └─ scriptLibrary.test.mjs run with: node tests/scriptLibrary.test.mjs
```

### Key design decisions

| Decision | Rationale |
|---|---|
| Snapshot-based undo/redo (`history.js`) | Structural ops (insert/delete row/col) shift many cells; snapshots are trivially correct vs. hand-written inverses. Grids are small, memory is cheap. Limit: 100 snapshots. |
| Sparse cell map (`model.js`) | `cells["row:col"]` map + `rowCount`/`colCount`; empty cells simply don't exist. All mutations go through exported functions. |
| Store singleton via module scope | `useSpreadsheet()` returns the same store everywhere; provided once at app root. No Pinia/Vue Router (no build step). |
| Scripts in a Web Worker | Infinite loops freeze the worker, not the UI. A watchdog (`useScriptRunner.js`) terminates the worker after 5 s and respawns on next run. Scripts never touch the live sheet — the store applies the returned grid as **one undoable operation**, only if the script finished without throwing. |
| Autosave to localStorage | Debounced `watch` on the reactive sheet (`useSpreadsheet.js`); script library is saved separately. Backend isolated in `state/persistence.js` so it can be swapped for IndexedDB/server later. |
| No-build Vue via import map | Zero toolchain; `vendor/` holds the pinned runtime. Trade-off: no SFCs, no tree-shaking — acceptable for this app. |

---

## Data model

```js
sheet = {
  rowCount: 50,          // fixed grid size (initial: 50 × 26)
  colCount: 26,
  cells: {
    "0:0": {             // key = `${row}:${col}`, 0-based
      value: "hello",    // always a string ('' = empty)
      style: { bold: true, italic: false, underline: false, align: "left" }
    }
  }
}
```

Selection is `{ focus: {row, col}, anchor: {row, col} }` (normalized by `core/selection.js`).

---

## Store API (`composables/useSpreadsheet.js`)

The single mutation surface. Components/menus/toolbar/keyboard all call these:

- **State:** `sheet`, `selection`, `editing`, `savedAt`, `fileName`
- **Derived:** `range`, `undoAvailable`, `redoAvailable`, `selectionLabel`, `styleState`
- **Selection:** `selectCell`, `setFocusCell`, `moveActive(dr, dc, extend)`, `selectRow`, `selectColumn`, `selectAll`, `setRange`
- **Editing:** `beginEditing(row, col, seed?)`, `commitEditing`, `cancelEditing`
- **Formatting:** `toggleBold`, `toggleItalic`, `toggleUnderline`, `setAlign`
- **Clipboard:** `getCopyText`, `copySelection`, `cutSelection`, `pasteText`, `pasteFromClipboard`, `deleteSelection`
- **Structure:** `insertRowAbove/Below`, `insertColumnLeft/Right`, `deleteSelectedRows/Columns`
- **History & workbook:** `undo`, `redo`, `newWorkbook`
- **CSV:** `exportCsv`, `importCsvDialog`, `importCsvText`
- **Scripts:** `scriptPanelOpen`, `scriptRunning`, `toggleScriptPanel`, `runScript`, `scriptPanelWidth`, `setScriptPanelWidth`

---

## Script panel — user-facing `sheet` API

Defined in `core/scriptApi.js` (`createScriptEnv`). User scripts receive `sheet`, `console`, and the utility functions below as function arguments (via `new Function`, strict mode, wrapped in an IIFE so top-level `return` works):

| API | Notes |
|---|---|
| `sheet.numRows`, `sheet.numCols` | Grid dimensions |
| `sheet.getValue(ref)` / `getValue(row, col)` | String value; `ref` = `"B2"` or `{row, col}` |
| `sheet.setValue(ref, value)` / `setValue(row, col, value)` | Coerced to string; throws `RangeError` if out of bounds |
| `sheet.getRange("A1:B5")` | Range object: `.label`, `.startRow`, `.startCol`, `.numRows`, `.numCols`, `.values` (2D array), `.getValues()`, `.setValues(grid)` |
| `sheet.getDataRange()` | Range covering all non-empty cells |
| `sheet.getData()` / `sheet.setData(grid)` | 2D array over the used region / write from A1 |
| `sheet.selection` | Range object for the user's current selection |
| `console.log/info/warn/error/debug/table` | All captured; max 200 lines, shown in the panel |

Predefined utilities (`core/scriptUtils.js`, injected into every script's scope). Aggregations accept a single number, an array, a 2D grid, a range object (`.values`), or any mix — all arguments are flattened recursively:

| Utility | Notes |
|---|---|
| `sum(...)` | Numeric sum; `0` for empty input. e.g. `sum(sheet.getRange("A1:A10"))` |
| `average(...)` / `avg(...)` | Arithmetic mean; `null` when no numbers found |
| `min(...)` / `max(...)` | Smallest / largest number; `null` when none |
| `count(...)` | How many cells held a finite number (text/empties ignored) |
| `median(...)` | Middle value (mean of two middles for even counts); `null` when none |
| `indexOf(container, value)` | Position in an array or string (strict `===`), `-1` if absent |
| `includes(container, value)` | Whether an array or string contains `value` |
| `unique(array)` | Duplicate elements removed (first wins) |
| `flatten(array)` | Deep-flatten nested arrays into one 1D array |

Numeric rules: empty/whitespace strings, non-numeric strings (`"12px"`), booleans, `null`/`undefined` are ignored; numeric strings (`"12"`, `" 3 "`) are parsed. Scripts can shadow any utility with a local declaration — parameters, not globals.

Execution contract (`runScriptSource`): returns `{ values, logs, result, resultPresent, error }` — fully serializable for `postMessage`. On error, `values` is **discarded** by the store.

The panel also ships a dependency-free JS **formatter** (`core/formatCode.js`, Ctrl+Shift+F) and **syntax highlighter** (`core/highlight.js`, overlay technique: highlighted `<pre>` behind a transparent `<textarea>`, component `components/ScriptEditor.js`).

**Multiple scripts**: the panel is tabbed — each tab is a named script with its own source, persisted as one library (`core/scriptLibrary.js`, immutable reducers; `state/persistence.js` key `vue-spreadsheet:scripts:v2`). **Add** (+) creates `Script N`, **✕** deletes a tab (the last tab can't be removed — it resets to the starter instead), **double-click a tab** renames it inline. Each tab's last console output is kept in memory per tab. Existing users are migrated transparently: the legacy single-script key (`vue-spreadsheet:script:v1`, a raw source string) loads as a one-tab library and is dropped after migration.

---

## Keyboard shortcuts

Grid (`SheetGrid.js` global keydown; ignored while editing or when an input/textarea is focused):

| Keys | Action |
|---|---|
| Arrows / Tab | Move active cell (Shift extends selection) |
| Enter / F2 | Edit cell (any printable char also starts editing, seeded) |
| Delete / Backspace | Clear selection |
| Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y | Undo / Redo |
| Ctrl+C / X / V | Copy / Cut / Paste |
| Ctrl+B / I / U | Bold / Italic / Underline |
| Ctrl+A | Select all |
| Ctrl+S / Ctrl+O | Export CSV / Open CSV |

Script panel: **Ctrl+Enter** run, **Ctrl+Shift+F** format. Drag the panel's left edge to resize it (double-click resets to 380px; width persists in localStorage under `vue-spreadsheet:ui:v1`).

---

## File map

| Path | Lines (approx) | Purpose |
|---|---|---|
| `index.html` | tiny | Import map, CSS link, module entry |
| `src/main.js` | tiny | App bootstrap |
| `src/App.js` | small | Root layout composition only |
| `src/components/Toolbar.js` | ~200 | Toolbar + menu definitions (File/Edit/Insert/Format); emits store actions |
| `src/components/AppMenu.js` | small | Generic dropdown menu (presentation-only, props + `select` event) |
| `src/components/SheetGrid.js` | ~550 | Virtualized grid rendering, mouse selection, in-cell editor, context menu, global shortcuts |
| `src/components/StatusBar.js` | small | Selection label, save status |
| `src/components/ScriptPanel.js` | ~230 | Tabbed multi-script editor UI, run/format buttons, per-tab console output |
| `src/components/ScriptEditor.js` | small | Syntax-highlighted code editor (`v-model`, overlay technique) |
| `src/composables/useSpreadsheet.js` | ~600 | The store (see API above) |
| `src/composables/useScriptRunner.js` | ~110 | Worker lifecycle, busy guard, 5 s watchdog |
| `src/composables/useCsvFile.js` | small | `pickCsvFile()`, `downloadCsv()` |
| `src/composables/useClipboard.js` | small | Clipboard API wrapper + `execCommand` fallback |
| `src/core/*` | see above | Pure domain logic (see architecture) |
| `src/state/persistence.js` | small | localStorage save/load, validated |
| `src/styles/main.css` | ~380 | All styling, BEM-ish naming per component prefix (`sg-`, `app-menu`, `.code-editor`) |
| `vendor/vue.esm-browser.prod.js` | — | Pinned Vue 3 runtime (prod, ESM) |

---

## Conventions

- **No semicolon-free/style mixing**: semicolons on, single quotes, 2-space indent, 100-col-ish lines.
- Every file starts with a block comment explaining *why* the module exists and its constraints. Keep those updated.
- Components: Options API with `setup()` (or plain `setup()` + `template` string). Props/emits always declared. No global event buses — pass data via props/events or the store.
- CSS classes are prefixed per component (`sg-` = SheetGrid, `app-menu` = AppMenu). Keep styles scoped by these prefixes in `main.css`.
- Errors thrown from `core/` use standard `Error`/`RangeError`/`TypeError` with human-readable messages (they surface in the script panel).
- When adding a feature: decide the layer first (pure logic → `core/`, reactive glue → `composables/`, presentation → `components/`), then wire the store action, then the UI.

## Adding features — recipes

- **New mutation (e.g. find & replace):** add a pure helper in `core/` if it's non-trivial → wrap in a `useSpreadsheet` action (gets undo + autosave for free) → call from Toolbar/menu/shortcut.
- **New script API method:** extend the `sheet` object in `core/scriptApi.js` `createScriptEnv()`, add bounds checks and throw typed errors; it's automatically available to the worker. Update the table above.
- **New script utility** (e.g. a spreadsheet `stdev`): export it from `core/scriptUtils.js` — `scriptApi.js` injects every named export into scripts automatically. Add a case to `tests/scriptUtils.test.mjs` and run `node tests/scriptUtils.test.mjs`.
- **New theme/dark mode:** CSS-only — add a class on `<html>` and override the custom properties/component prefixes in `main.css`.

## Known limitations (by design, for now)

- Fixed grid size (50×26); no dynamic row/col growth on paste beyond bounds
- No formulas, charts, merged cells, or cell-level rich text
- Autosave is localStorage-only (single workbook, ~5 MB cap)
- Script worker watchdog uses wall-clock termination (5 s), no fine-grained interruption
