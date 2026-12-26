<script setup>
/**
 * ScriptPanel.vue
 *
 * Slide-in panel for user JavaScript. The script LIBRARY (tabs, names,
 * sources) lives in the STORE (composables/useSpreadsheet.js) so that .vwb
 * workbook files can carry it alongside the sheets; the store persists it
 * to localStorage via state/persistence.js. The pure model is
 * core/scriptLibrary.js.
 *
 * Each tab keeps its own source and its last console output (outputs live
 * in memory only). Running a script delegates to store.runScript(), which
 * copies the grid, executes the code in a sandboxed Web Worker
 * (core/scriptWorker.js + core/scriptApi.js) and applies the mutated grid
 * as ONE undoable change.
 */
import { computed, ref } from 'vue';
import { useSpreadsheet } from '../composables/useSpreadsheet.js';
import { formatJavaScript } from '../core/formatCode.js';
import {
  addScript, removeScript, renameScript,
  setActive, updateSource, STARTER_SOURCE,
} from '../core/scriptLibrary.js';
import ScriptEditor from './ScriptEditor.vue';

const store = useSpreadsheet();

/* --- Library state (owned by the store; persisted + saved in .vwb) --- */
const scripts = store.library;
// Last console output per script id (memory only, not persisted).
const outputs = ref({});

const activeScript = computed(
  () => scripts.value.scripts.find((s) => s.id === scripts.value.activeId) ?? scripts.value.scripts[0],
);
const source = computed({
  get: () => activeScript.value?.source ?? '',
  set: (value) => {
    const current = activeScript.value;
    if (!current) return;
    scripts.value = updateSource(scripts.value, current.id, value);
  },
});
const activeId = computed(() => scripts.value.activeId);

/* --- mode / trigger controls ------------------------------------------ */

function onModeChange(e) {
  store.setScriptMode(activeId.value, e.target.value);
}
function onTriggerSheetChange(e) {
  store.setScriptTrigger(activeId.value, { sheetName: e.target.value });
}
function onTriggerRangeChange(e) {
  store.setScriptTrigger(activeId.value, { range: e.target.value.trim() });
}
function onEnabledChange(e) {
  store.setScriptEnabled(activeId.value, e.target.checked);
}
// Manual console entries first, then this tab's automatic (trigger) runs.
// NOTE: store refs must be pulled out into top-level bindings and read via
// .value here — `store.triggerOutputs` itself is a Ref, not the object.
const consoleEntries = computed(() => [
  ...(outputs.value[activeId.value] ?? []),
  ...(triggerOutputs.value[activeId.value] ?? []),
]);

function selectTab(id) {
  if (renamingId.value && renamingId.value !== id) commitRename();
  scripts.value = setActive(scripts.value, id);
}

function addNewScript() {
  if (renamingId.value) commitRename();
  scripts.value = addScript(scripts.value);
}

function deleteScript(id) {
  const target = scripts.value.scripts.find((s) => s.id === id);
  if (!target) return;
  // The core keeps the library non-empty: deleting the only tab resets it.
  const isLast = scripts.value.scripts.length === 1;
  const message = isLast
    ? 'This is your only script. Reset it to the example script?'
    : `Delete "${target.name}"? Its source cannot be recovered.`;
  if (!window.confirm(message)) return;
  scripts.value = removeScript(scripts.value, id);
  // Drop the deleted tab's output; the rest keep their history.
  const next = { ...outputs.value };
  delete next[id];
  outputs.value = next;
}

/* --- Rename (double-click a tab) ---------------------------------- */
const renamingId = ref(null);
const renameDraft = ref('');
let renameFocused = false;

// Function ref: focuses the inline input as soon as it is mounted.
// The flag prevents re-focusing on every re-render (ref callbacks run
// again on patches, which would fight the caret).
function renameInputRef(el) {
  if (el && renamingId.value && !renameFocused) {
    renameFocused = true;
    el.focus();
    el.select();
  }
}

function startRename(id) {
  renameFocused = false;
  renamingId.value = id;
  renameDraft.value = scripts.value.scripts.find((s) => s.id === id)?.name ?? '';
}

function commitRename() {
  if (!renamingId.value) return;
  scripts.value = renameScript(scripts.value, renamingId.value, renameDraft.value);
  renamingId.value = null;
}

function cancelRename() {
  renamingId.value = null;
}

function onRenameKeydown(event) {
  if (event.key === 'Enter') {
    event.preventDefault();
    commitRename();
  } else if (event.key === 'Escape') {
    event.preventDefault();
    cancelRename();
  }
}

function resetScript() {
  const id = scripts.value.activeId;
  const name = activeScript.value?.name ?? '';
  if (!window.confirm(`Reset "${name}" to the example script?`)) return;
  const next = { ...scripts.value };
  next.scripts = scripts.value.scripts.map((s) =>
    s.id === id ? { ...s, source: STARTER_SOURCE } : s,
  );
  scripts.value = next;
  outputs.value = { ...outputs.value, [id]: [] };
  store.clearTriggerOutputs(id);
}

function formatScript() {
  try {
    source.value = formatJavaScript(source.value);
  } catch (err) {
    // Formatting is best-effort; don't let a parse edge case block.
    console.warn('formatScript failed:', err);
  }
}

async function run() {
  let out;
  try {
    // Defensive: never trust the result shape blindly (a stale cached
    // module or an unexpected failure must not break the console).
    out = (await store.runScript(source.value, scripts.value.activeId)) ?? {};
  } catch (err) {
    out = {
      logs: [], resultPresent: false, applied: 0,
      error: { name: 'Error', message: String(err?.message ?? err) },
    };
  }
  const entries = [];
  const logs = Array.isArray(out.logs) ? out.logs : [];
  for (const line of logs) entries.push({ type: 'log', text: String(line) });
  if (out.resultPresent) entries.push({ type: 'result', text: `\u2192 ${out.result}` });
  if (out.error) {
    entries.push({ type: 'error', text: `${out.error.name}: ${out.error.message}` });
  } else if (out.applied > 0) {
    entries.push({ type: 'ok', text: `Applied ${out.applied} changed cell(s). Ctrl+Z reverts.` });
  } else {
    entries.push({ type: 'ok', text: 'Script finished — no cells changed.' });
  }
  // A manual run supersedes this tab's automatic-run log.
  store.clearTriggerOutputs(scripts.value.activeId);
  outputs.value = { ...outputs.value, [scripts.value.activeId]: entries };
}

/* --- Horizontal resize ------------------------------------------
 * A handle on the panel's left edge drags the width via pointer
 * events (works for mouse, pen and touch). The store clamps and
 * debounces the persisted value; we only translate pointer X into
 * pixels (panel grows leftward, so width = viewport - clientX). */
function startResize(event) {
  if (event.button !== 0 && event.pointerType === 'mouse') return;
  event.preventDefault();

  const onMove = (e) => {
    store.setScriptPanelWidth(window.innerWidth - e.clientX);
  };
  const onUp = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
    document.body.classList.remove('is-resizing');
  };

  // Suppress text selection / grid highlighting while dragging.
  document.body.classList.add('is-resizing');
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
}

function onEditorKeydown(event) {
  if (event.ctrlKey && event.key === 'Enter') {
    event.preventDefault();
    run();
  } else if (event.ctrlKey && event.shiftKey && event.key === 'f') {
    event.preventDefault();
    formatScript();
  }
}

// Store refs used directly in the template (and in computed getters above).
// Top-level bindings are auto-unwrapped, unlike refs nested in the plain
// store object — `store.sheetNames` in a template is a Ref, not an array.
const scriptRunning = store.scriptRunning;
const panelWidth = store.scriptPanelWidth;
const sheetNames = store.sheetNames;
const triggerOutputs = store.triggerOutputs;
</script>

<template>
  <aside
    class="script-panel"
    aria-label="Script panel"
    :style="{ flexBasis: panelWidth + 'px' }"
  >
    <div
      class="script-panel__resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize script panel"
      title="Drag to resize"
      @pointerdown="startResize"
      @dblclick="store.setScriptPanelWidth(380)"
    ></div>

    <div class="script-panel__header">
      <span class="script-panel__title">&lt;/&gt; Script</span>
      <button
        type="button"
        class="script-panel__btn script-panel__btn--run"
        :disabled="scriptRunning"
        title="Run script (Ctrl+Enter)"
        @click="run"
      >{{ scriptRunning ? 'Running…' : '▶ Run' }}</button>
      <button type="button" class="script-panel__btn" title="Format code (Ctrl+Shift+F)" @click="formatScript">{ }</button>
      <button type="button" class="script-panel__btn" title="Reset this script to the example" @click="resetScript">↺</button>
      <button type="button" class="script-panel__btn" title="Close panel" @click="store.toggleScriptPanel()">✕</button>
    </div>

    <div class="script-panel__tabs" role="tablist" aria-label="Scripts">
      <div
        v-for="tab in scripts.scripts"
        :key="tab.id"
        class="script-panel__tab"
        :class="{ 'script-panel__tab--active': tab.id === activeId }"
        role="tab"
        :aria-selected="tab.id === activeId"
        :title="tab.name + ' (double-click to rename)'"
        @click="selectTab(tab.id)"
        @dblclick="startRename(tab.id)"
      >
        <input
          v-if="renamingId === tab.id"
          class="script-panel__tab-input"
          ref="renameInputRef"
          v-model="renameDraft"
          @keydown="onRenameKeydown"
          @blur="commitRename"
          @click.stop
        />
        <span v-else class="script-panel__tab-name">{{ tab.name }}</span>
        <button
          v-if="renamingId !== tab.id"
          type="button"
          class="script-panel__tab-close"
          :title="scripts.scripts.length === 1 ? 'Reset the only script' : 'Delete this script'"
          aria-label="Delete script"
          @click.stop="deleteScript(tab.id)"
          @dblclick.stop
        >×</button>
      </div>
      <button
        type="button"
        class="script-panel__tab script-panel__tab--add"
        title="New script"
        @click="addNewScript"
      >＋</button>
    </div>

    <div class="script-panel__mode" role="group" aria-label="Script mode">
      <label class="script-panel__mode-field">
        Run
        <select
          class="script-panel__mode-select"
          :value="activeScript?.mode ?? 'manual'"
          :disabled="scriptRunning"
          title="Manual: only via ▶ Run · Utility: predefined in every run · On change: auto-runs when a watched range is edited"
          @change="onModeChange"
        >
          <option value="manual">Manually (▶ Run)</option>
          <option value="utility">Utility (prelude — auto-included)</option>
          <option value="onchange">On change (auto-run)</option>
        </select>
      </label>
      <template v-if="activeScript?.mode === 'onchange'">
        <label class="script-panel__mode-field" title="Sheet whose edits fire this script">
          Sheet
          <select
            class="script-panel__mode-select"
            :value="activeScript.trigger?.sheetName ?? ''"
            :disabled="scriptRunning"
            @change="onTriggerSheetChange"
          >
            <option v-if="activeScript.trigger?.sheetName && !sheetNames.includes(activeScript.trigger.sheetName)" :value="activeScript.trigger.sheetName">
              {{ activeScript.trigger.sheetName }} (missing)
            </option>
            <option v-for="name in sheetNames" :key="name" :value="name">{{ name }}</option>
          </select>
        </label>
        <input
          class="script-panel__trigger-range"
          :value="activeScript.trigger?.range ?? ''"
          :disabled="scriptRunning"
          placeholder="A1:B10 (empty = whole sheet)"
          title="Cells that must change to fire this trigger; empty means any edit on the sheet fires it"
          @change="onTriggerRangeChange"
        />
        <label class="script-panel__mode-field" title="Enable/disable this trigger without losing its settings">
          <input type="checkbox" :checked="activeScript.enabled !== false" :disabled="scriptRunning" @change="onEnabledChange" />
          Enabled
        </label>
      </template>
      <span v-else-if="activeScript?.mode === 'utility'" class="script-panel__mode-note">
        Runs before every other script as a prelude.
      </span>
    </div>

    <ScriptEditor
      v-model="source"
      :disabled="scriptRunning"
      @keydown="onEditorKeydown"
    />

    <div class="script-panel__hint">
      sheet.getValue("A1") · sheet.setValue("B2", v) · sheet.getRange("A1:B10") ·
      sheet.getData() · sheet.setData(grid) · sheet.selection · console.log() · top-level return
      <br />
      Formatting: range.setStyle({ bold, italic, underline, align, bg, color }) ·
      setBackgroundColor("#ffee00") · setFontColor("#dc2626") · getStyle(r, c) · getStyles()
      <br />
      Utilities: sum · average/avg · min · max · count · median · find · indexOf · includes · unique · flatten
    </div>

    <div class="script-panel__console">
      <p v-if="consoleEntries.length === 0" class="script-panel__placeholder">
        Output appears here. The script only sees a copy of the sheet —
        nothing is applied until it finishes successfully.
      </p>
      <p
        v-for="(entry, i) in consoleEntries"
        :key="i"
        class="script-panel__line"
        :class="'script-panel__line--' + entry.type"
      >{{ entry.text }}</p>
    </div>
  </aside>
</template>
