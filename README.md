# Vue Spreadsheet

An Excel-like spreadsheet editor built with **Vue 3 + Vite** — multi-sheet workbooks, cell editing, formatting, CSV/JSON import, `.vwb` save files, undo/redo, and a sandboxed **JavaScript scripting panel** with per-script run modes and change triggers. Deliberately has **no formulas** (all cell values are plain strings). The only runtime dependency is `fflate` (MIT) for zip plumbing.

---

## Quick start for AI assistants

Read this file first — it encodes the project's architecture rules and invariants. If you follow them, any change stays consistent with the codebase.

### How to run

```bash
npm install
npm run dev      # Vite dev server with HMR
npm run build    # production build -> dist/
npm run preview  # serve the production build
npm test         # node --test over tests/*.test.mjs (pure core modules)
```

The app is browser code built by Vite; `index.html` is the Vite entry (`/src/main.js`). ES modules require an HTTP origin — opening `index.html` via `file://` will **not** work.

### Golden rules (do not violate)

1. **Components never import from `core/` mutation helpers or `state/`.** Every mutation goes through an action on the `useSpreadsheet()` store, which guarantees undoability and autosave.
2. **`core/` is pure JavaScript** — no Vue imports, no DOM, no `window`. It must run in a Web Worker and be unit-testable.
3. **Components are Vue 3 single-file components (`.vue`) built by Vite.** They hold presentation and layout only — no business logic. The only runtime dependency is `fflate` (MIT, zip plumbing isolated in `core/zipFile.js`); Vue itself comes from npm.
4. **All UI state lives in the store singleton** (`composables/useSpreadsheet.js`). Components are dumb views; `App.vue` holds only layout state.
5. **User scripts run in a Web Worker sandbox** with a *copy* of the sheet. Never give user scripts direct access to the live sheet, DOM, or network. Script writes come back through the store as **one undoable operation**, whether the run was manual or trigger-driven.

### Non-goals

- No formulas / expression evaluation (by design — values only)
- No backend, no database; the only runtime dependency is `fflate` (MIT, zip)
- No TypeScript. Dev-only tooling: Vite (build/HMR) and `node:test` (tests via `npm test`)

---

## Architecture

Layered, unidirectional data flow. Each layer may only depend on the one below it:

```
index.html                 Vite entry (module script -> /src/main.js)
vite.config.js             build config (dev-only tooling)
  └─ src/main.js           createApp(App).mount('#app')
       └─ App.vue          root: layout only (Toolbar / SheetGrid / SheetTabs / ScriptPanel / StatusBar)
            ├─ components/      Vue SFCs — presentation only, no business logic
            │    ├─ Toolbar.vue      toolbar + File/Edit/Insert/Format menus; emits store actions
            │    ├─ AppMenu.vue      generic dropdown menu (props + `select` event)
            │    ├─ SheetGrid.vue    virtualized grid, mouse selection, in-cell editor, shortcuts
            │    ├─ SheetTabs.vue    sheet tabs (add menu: sheet / dashboard, rename / move / activate)
            │    ├─ ScriptPanel.vue  tabbed script editor: mode + trigger controls, console
            │    ├─ ScriptEditor.vue syntax-highlighted code editor (overlay technique)
            │    └─ StatusBar.vue    selection label, file name + dirty marker, save status
            ├─ composables/     reactive glue (may use Vue)
            │    ├─ useSpreadsheet.js   ← THE store (singleton via module scope)
            │    ├─ useScriptRunner.js  worker lifecycle, queued runs, 5 s watchdog
            │    ├─ useCsvFile.js       file pickers / downloads
            │    └─ useClipboard.js     async clipboard API + fallback
            ├─ core/            pure domain logic (NO Vue, NO DOM) — unit-testable
            │    ├─ model.js         single-sheet data structure + structural mutations
            │    ├─ workbook.js      multi-sheet workbook (ordered sheets + activeId)
            │    ├─ history.js       snapshot-based undo/redo
            │    ├─ selection.js     selection/range math
            │    ├─ cellRef.js       "A1" / "A1:B5" ⇄ {row, col} conversion
            │    ├─ csv.js           RFC 4180 parse/serialize
            │    ├─ jsonTable.js     JSON array -> header/rows grid
            │    ├─ clipboard.js     TSV clipboard text ⇄ grid
            │    ├─ scriptApi.js     sandboxed `sheet` API + script executor
            │    ├─ scriptUtils.js   predefined script utilities (sum, average, …)
            │    ├─ scriptLibrary.js immutable multi-script model (add/rename/remove/mode/trigger)
            │    ├─ triggerEngine.js pure diff/overlap/runaway-guard logic for onchange triggers
            │    ├─ workbookFile.js  .vwb encode/decode (pure; zip layout lives here)
            │    ├─ zipFile.js       fflate zip plumbing (the only fflate import in the app)
            │    ├─ scriptWorker.js  Web Worker entry point
            │    ├─ formatCode.js    JS code formatter for the script panel
            │    └─ highlight.js     JS syntax highlighter (tokenizer)
            └─ state/
                 └─ persistence.js   localStorage save/load with validation
       └─ tests/         node --test suites for pure core modules (no browser needed)
            model / history / selection / cellRef / csv / jsonTable / highlight /
            formatCode / scriptUtils / scriptLibrary / scriptApi / triggerEngine /
            workbookFile / zipFile   (*.test.mjs)
```

### Key design decisions

| Decision | Rationale |
|---|---|
| Snapshot-based undo/redo (`history.js`) | Structural ops (insert/delete row/col) shift many cells; snapshots are trivially correct vs. hand-written inverses. Grids are small, memory is cheap. Limit: 100 snapshots. |
| Sparse cell map (`model.js`) | `cells["row:col"]` map + `rowCount`/`colCount`; empty cells simply don't exist. All mutations go through exported functions. |
| Store singleton via module scope | `useSpreadsheet()` returns the same store everywhere; provided once at app root. No Pinia/Vue Router needed at this size. |
| Scripts in a Web Worker | Infinite loops freeze the worker, not the UI. A watchdog (`useScriptRunner.js`) terminates the worker after 5 s and respawns on next run; runs are queued, never concurrent. Scripts never touch the live sheet — the store applies the returned grid as **one undoable operation**, only if the script finished without throwing. |
| Script run modes (`manual` / `utility` / `onchange`) | Scripts declare *when* they run: manual (Run/Ctrl+Enter only), utility (prelude to every run — shared helpers), onchange (auto-run when an edit hits a sheet/range). Trigger decisions are pure (`core/triggerEngine.js`); the store owns timing (diff → debounce → run). |
| Autosave to localStorage | Debounced `watch` on the reactive workbook (`useSpreadsheet.js`); script library is saved separately. Backend isolated in `state/persistence.js` so it can be swapped for IndexedDB/server later. |
| `.vwb` = plain zip (fflate, MIT) | Data and formatting stay strictly separated inside the archive: CSV for values, per-sheet `.fmt.json` for styles, one `library.json` for scripts. Everything human-readable; format code is pure and unit-tested. |
| Vite + SFCs | One dev-only dependency buys HMR, single-file components, and a minified production build (`dist/`). Runtime dependency budget: `fflate` only. The pre-Vite `vendor/` import-map runtime is no longer used by the app. |

---

## Data model

```js
workbook = {
  sheets: [               // ordered collection (core/workbook.js)
    {
      id: "s1",           // unique, stable across renames
      name: "Sheet 1",    // auto-uniquified on add
      rowCount: 50,       // fixed grid size (initial: 50 × 26)
      colCount: 26,
      cells: {
        "0:0": {          // key = `${row}:${col}`, 0-based
          value: "hello", // always a string ('' = empty)
          style: { bold: true, italic: false, underline: false, align: "left",
                   link: "https://example.com" }  // optional hyperlink
        }
      }
    }
  ],
  activeId: "s1"
}
```

Each sheet keeps the exact `core/model.js` shape, so every grid helper (getCell, setCell, insertRowsAt, csv, …) works on a sheet unchanged.

Selection is `{ focus: {row, col}, anchor: {row, col} }` (normalized by `core/selection.js`).

---

## Store API (`composables/useSpreadsheet.js`)

The single mutation surface. Components/menus/toolbar/keyboard all call these:

- **State:** `workbook`, `selection`, `editing`, `savedAt`, `fileName`, `dirty`, `library`, `sheetNames`, `triggerOutputs`
- **Derived:** `range`, `undoAvailable`, `redoAvailable`, `selectionLabel`, `styleState`
- **Selection:** `selectCell`, `setFocusCell`, `moveActive(dr, dc, extend)`, `selectRow`, `selectColumn`, `selectAll`, `setRange`
- **Editing:** `beginEditing(row, col, seed?)`, `commitEditing`, `cancelEditing`
- **Sheets:** `addSheet`, `renameSheet`, `moveSheet`, `setActiveSheet(id)` (all undoable via history)
- **Formatting:** `toggleBold`, `toggleItalic`, `toggleUnderline`, `setAlign`
- **Clipboard:** `getCopyText`, `copySelection`, `copySelectionReference`, `cutSelection`, `pasteText`, `pasteFromClipboard`, `deleteSelection`
- **Structure:** `insertRowAbove/Below`, `insertColumnLeft/Right`, `deleteSelectedRows/Columns`
- **History & workbook:** `undo`, `redo`, `newWorkbook`
- **CSV:** `exportCsv`, `importCsvDialog`, `importCsvText`
- **JSON import:** `importJsonDialog`, `importJsonText` — loads a JSON array of objects as a table: every element is a row, nested objects flatten to dotted headers (`address.city`), arrays flatten with indices (`tags.0`), headers are the union of fields in first-seen order, missing fields stay empty. Bad JSON surfaces as an alert.
- **Workbook files (`.vwb`):** `saveWorkbookFile`, `exportWorkbook`, `openWorkbookDialog`, `openWorkbook` — see [Workbook files](#workbook-files-vwb).
- **Scripts:** `scriptPanelOpen`, `scriptRunning`, `toggleScriptPanel`, `runScript(source, scriptId?)`, `scriptPanelWidth`, `setScriptPanelWidth`, `setScriptMode(id, mode)`, `setScriptTrigger(id, { sheetName, range })`, `setScriptEnabled(id, enabled)`, `triggerOutputs`, `clearTriggerOutputs(scriptId?)` — see [Script modes & triggers](#script-modes--triggers).

## Workbook files (`.vwb`)

The native save format: one `.vwb` file per document — a plain **zip archive** (fflate, MIT) that keeps data and formatting strictly separated:

```
workbook.vwb
├─ manifest.json           magic string + format version, sheet order,
│                          names, row/col sizes, activeIndex
├─ sheets/
│  ├─ sheet-0.csv          sheet 0 cell VALUES (RFC 4180, UTF-8) — values only
│  ├─ sheet-0.fmt.json     styled cells of sheet 0: {"row:col": {…style}}
│  │                       (omitted entirely when the sheet has no formatting)
│  ├─ sheet-1.csv
│  └─ …                    one CSV (+ optional .fmt.json) per sheet, tab order
└─ scripts/
   └─ library.json         the whole script library: { id, name, source,
                            mode, trigger, enabled } per tab (optional)
```

A magic string in every manifest lets the loader reject random zips with a human-readable error.

- **CSV load creates a new sheet inside the current workbook** (never replaces it); the workbook file keeps every sheet together.
- Saving sets the filename + clears the dirty marker; the status bar shows `name.vwb •` while unsaved changes exist.
- Opening replaces all sheets, restores the script library, and resets undo history (no undo across an open).
- Corrupt/invalid files surface an alert and leave the current workbook untouched (decoding happens fully before any state changes).
- Format lives in `core/workbookFile.js` (pure, unit-tested); zip plumbing in `core/zipFile.js`. Saving is a one-way download (no write-back to the picked file handle yet).

---

## Hyperlinks

Any cell can carry a link in `style.link` (a plain string, so it flows through the normal style/undo/persistence pipeline with no special-casing). Pure logic lives in `core/links.js`; UI wiring in `SheetGrid.js` and `useSpreadsheet.js`.

**Accepted targets**
- External: `https://…`, `http://…`, `mailto:…` — opened in the browser (mailto via `location`).
- Internal **hash anchors**, resolved inside the workbook:
  `#A1` (current sheet) · `#A1:B5` (range → top-left) · `#Sheet1!A1` · `#'Sheet 2'!C7` (quoted names) · `#Sheet1` (that sheet's top-left).

**Ways to set a link**
- Context menu: **Link cell…** (prompts for the target) / **Remove link**.
- Typing/pasting: committing edited text or pasting a value that is *entirely* a URL or valid anchor auto-links the cell (text merely containing a URL stays plain); other content removes a stale link. Undo-safe.
- Scripts: `range.setStyle({ link: … })`, `range.setHyperlink(href)`, `range.clearHyperlink()` — validated (invalid targets throw a script error), and script formatting carries `style.link` like any other style.

**Following a link**: click or Ctrl+click a linked cell (rendered blue + underlined, pointer cursor, href as tooltip). External links open the browser; internal ones commit any pending edit, switch to the target sheet (exact name, then case-insensitive) and select the target cell, scrolled into view.

---

## Filtering & sorting

Each column header carries a small ▼ button that opens a per-column menu (Excel-style). Pure logic lives in `core/filterSort.js`; UI wiring in `SheetGrid.vue` and `useSpreadsheet.js`.

- **Sorting**: Sort A → Z / Z → A from the menu; sorts all data rows below the header, values compare naturally (case-insensitive, numbers numerically), blanks go last. The active sort shows a ▲/▼ indicator on the header. Undoable (Ctrl+Z).
- **Filtering**: check/uncheck the distinct values found in the column (blanks get a dedicated `(Blanks)` entry); the filter applies live per checkbox. Unmatched rows are hidden — virtualized rendering skips them entirely, and arrow-key navigation walks only visible rows.
- Filters and sorts are per sheet and keyed by sheet id, so they persist while switching tabs (and are cleared on New/Open workbook). Clear via the menu (per column) — no global button yet.

---

## Script panel — user-facing `sheet` API

Defined in `core/scriptApi.js` (`createScriptEnv`). User scripts receive `sheet`, `console`, and the utility functions below as function arguments (via `new Function`, strict mode, wrapped in an IIFE so top-level `return` works):

| API | Notes |
|---|---|
| `sheet.numRows`, `sheet.numCols` | Grid dimensions |
| `sheet.getValue(ref)` / `getValue(row, col)` | String value; `ref` = `"B2"` or `{row, col}` |
| `sheet.setValue(ref, value)` / `setValue(row, col, value)` | Coerced to string; throws `RangeError` if out of bounds |
| `sheet.getRange("A1:B5")` | Range object: `.label`, `.startRow`, `.startCol`, `.numRows`, `.numCols`, `.values` (2D array), `.getValues()`, `.setValues(grid)` |
| `range.setStyle(props)` | Merge style props `{ bg, color, bold, italic, underline, align, link }`; invalid keys throw. `link: null` clears the hyperlink |
| `range.setBackgroundColor(c)` / `setColor(c)` / `setBold()` / `setItalic()` / `setUnderline()` / `setAlign(a)` | Shorthands for `setStyle` |
| `range.setHyperlink(href)` / `range.clearHyperlink()` | Set/clear a hyperlink (`https://…`, `mailto:…` or internal anchor `#Sheet1!A1`) |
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
| `find(range, value)` | First match scanned row-by-row. Range object → absolute cell id (`"B3"`); 2D grid → id assuming it starts at A1; 1D array → index; string → char index. Loose compare (`3` matches `"3"`), `null` matches empty cells, `null` when absent |
| `indexOf(container, value)` | Position in an array or string (strict `===`), `-1` if absent |
| `includes(container, value)` | Whether an array or string contains `value` |
| `unique(array)` | Duplicate elements removed (first wins) |
| `flatten(array)` | Deep-flatten nested arrays into one 1D array |

Numeric rules: empty/whitespace strings, non-numeric strings (`"12px"`), booleans, `null`/`undefined` are ignored; numeric strings (`"12"`, `" 3 "`) are parsed. Scripts can shadow any utility with a local declaration — parameters, not globals.

Execution contract (`runScriptSource`): returns `{ values, logs, result, resultPresent, error }` — fully serializable for `postMessage`. On error, `values` is **discarded** by the store.

The panel also ships a dependency-free JS **formatter** (`core/formatCode.js`, Ctrl+Shift+F) and **syntax highlighter** (`core/highlight.js`, overlay technique: highlighted `<pre>` behind a transparent `<textarea>`, component `components/ScriptEditor.js`).

The editor has **autocomplete** (`core/completions.js`): a popup appears while typing (after 2 characters) with the script API (`sheet.*`, `range.*`, `workbook.getSheet`), utility functions (`sum`, `average`, …), globals (`console`, `Math`, `JSON`, …) and keywords. It is dot-aware (`range.set|` filters to Range methods), ranks prefix matches first, and shows a detail tooltip per candidate. Navigate with Arrow keys, accept with Tab/Enter/click, dismiss with Esc. **Ctrl+Space** forces the popup at the caret. Function candidates insert with `()` call parens.

**Multiple scripts**: the panel is tabbed — each tab is a named script with its own source, persisted as one library (`core/scriptLibrary.js`, immutable reducers; `state/persistence.js` key `vue-spreadsheet:scripts:v2`, which now also carries `mode`, `trigger`, `enabled` per script). **Add** (+) creates `Script N`, **✕** deletes a tab (the last tab can't be removed — it resets to the starter instead), **double-click a tab** renames it inline. Each tab's last console output is kept in memory per tab. Existing users are migrated transparently: the legacy single-script key (`vue-spreadsheet:script:v1`, a raw source string) loads as a one-tab library and is dropped after migration.

**Example scripts** live in `scripts/examples/` (not shipped with the app — paste into the panel). `link-enrollment-to-application.js` links every cell of `Enrollment__c!Application__c` to the matching `Id` row on `Application__c` via internal anchors (`#Application__c!A5`), logging unmatched rows.

## Script modes & triggers

Every script tab declares **when it runs** (store actions `setScriptMode` / `setScriptTrigger` / `setScriptEnabled`):

| Mode | Runs when | Notes |
|---|---|---|
| **manual** (default) | You press Run / Ctrl+Enter | Plain interactive script; writes go to its configured target sheet. |
| **utility** | Never on its own | When *enabled*, its source is prepended as a **prelude** to every manual and trigger run — put shared helpers here. Disabling it removes it from the prelude. |
| **onchange** | An edit lands on its trigger | Auto-runs against the live workbook; needs a target sheet. |

**Triggers** (`trigger: { sheetName, range }`): the target sheet plus an optional range string (`"B2:D10"`). An empty range means **always fire on any change to that sheet**; an unparseable range degrades to whole-sheet rather than failing. Trigger firing is decided purely in `core/triggerEngine.js`:

- The store deep-watches the workbook and diffs each sheet against the last observed grid into a **bounding rectangle** (`diffGrids`); a trigger fires when that rect overlaps its range (`rectsOverlap`).
- The watcher is **only mounted while an enabled `onchange` script exists** (`syncTriggerWatch`), and uses `flush: 'post'` so all mutations of one operation coalesce into a single dependency walk — bulk ops (row/col copy, paste, import) cost zero watcher time when no trigger is active. On mount the grids are cleared first, so edits made while disabled never fire retroactively.
- Runs are **debounced 400 ms per script**, so a drag or a burst of edits produces one run.
- Automation **never reacts to its own output**: script write-backs, undo/redo, new/open set a synchronous `suppressedSinceDiff` flag before mutating; the deferred diff reads it later and skips that run instead of firing triggers.
- A **runaway guard** (`createRunawayGuard`: >10 runs in 5 s) auto-disables a looping trigger and logs an error in its tab's console; the user can re-enable it.
- Trigger runs use the same worker pipeline as manual runs (queued, 5 s watchdog) and their applied cell changes are **one undoable operation** — Ctrl+Z reverts an auto-run.
- Per-trigger console output is kept in `triggerOutputs` (scriptId → log entries) and shown in the panel; deleted/replaced scripts are cleaned up automatically.

Stale triggers (target sheet renamed/deleted while saved in a `.vwb`) simply don't fire until retargeted in the panel.

---

## Keyboard shortcuts

Grid (`SheetGrid.js` global keydown; ignored while editing or when an input/textarea is focused):

| Keys | Action |
|---|---|
| Arrows / Tab | Move active cell (Shift extends selection) |
| Click / Shift+click | Select cell; Shift+click extends from the anchor (also works on row/column headers) |
| Enter / F2 | Edit cell (any printable char also starts editing, seeded) |
| Delete / Backspace | Clear selection |
| Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y | Undo / Redo |
| Ctrl+Space (script editor) | Force autocomplete popup |
| Tab / Enter in popup | Accept completion |
| Ctrl+C / X / V | Copy / Cut / Paste |
| Ctrl+B / I / U | Bold / Italic / Underline |
| Ctrl+A | Select all |
| Ctrl+8 / Ctrl+2 | Insert row above / below |
| Ctrl+4 / Ctrl+6 | Insert column left / right |
| Alt+Shift+↓ | Clone selected row(s) down |
| Alt+Shift+← | Clone selected column(s) left |
| Ctrl+↑ / ↓ / ← / → | Move selected row(s)/column(s) one line in that direction (the blocking line wraps to the band's far end; selection follows) |
| Click / Ctrl+click on a linked cell | Follow the hyperlink (external → browser, internal → jump to target) |
| Ctrl+S | Save workbook (`.vwb`) |
| Ctrl+O / Ctrl+Shift+O | Open CSV / Open workbook |

Script panel: **Ctrl+Enter** run, **Ctrl+Shift+F** format, **Tab** / **Shift+Tab** indent / outdent (the editor never lets Tab move focus; multi-line selections indent every non-blank line). Drag the panel's left edge to resize it (double-click resets to 380px; width persists in localStorage under `vue-spreadsheet:ui:v1`).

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
| `src/components/templates/*.template.js` | — | Each component's markup, as a plain exported template string (component files stay pure logic) |
| `src/composables/useSpreadsheet.js` | ~600 | The store (see API above) |
| `src/composables/useScriptRunner.js` | ~110 | Worker lifecycle, busy guard, 5 s watchdog |
| `src/composables/useCsvFile.js` | small | `pickCsvFile()`, `pickWorkbookFile()`, `downloadCsv()`, `downloadBlob()` |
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
- Filters sort/hide whole rows only in view; sort orders all data rows, not just the filtered-visible subset
- Autosave is localStorage-only (single workbook, ~5 MB cap)
- Script worker watchdog uses wall-clock termination (5 s), no fine-grained interruption
