/**
 * components/ScriptPanel.js
 *
 * Slide-in panel for user JavaScript. The script LIBRARY (tabs, names,
 * sources) is owned HERE (not the store): it is UI state, persisted to
 * localStorage independently of the workbook via state/persistence.js and
 * modelled by the pure core/scriptLibrary.js.
 *
 * Each tab keeps its own source and its last console output (outputs live
 * in memory only). Running a script delegates to store.runScript(), which
 * copies the grid, executes the code in a sandboxed Web Worker
 * (core/scriptWorker.js + core/scriptApi.js) and applies the mutated grid
 * as ONE undoable change.
 */
import { computed, ref, watch } from 'vue';
import { useSpreadsheet } from '../composables/useSpreadsheet.js';
import { loadScripts, saveScripts } from '../state/persistence.js';
import { formatJavaScript } from '../core/formatCode.js';
import {
  createDefaultLibrary, addScript, removeScript, renameScript,
  setActive, updateSource, STARTER_SOURCE,
} from '../core/scriptLibrary.js';
import ScriptEditor from './ScriptEditor.js';

export default {
  name: 'ScriptPanel',
  components: { ScriptEditor },

  setup() {
    const store = useSpreadsheet();

    /* --- Library state (persisted) ----------------------------------- */
    const library = ref(loadScripts() ?? createDefaultLibrary());
    // Last console output per script id (memory only, not persisted).
    const outputs = ref({});

    watch(library, (value) => saveScripts(value), { deep: true });

    const activeScript = computed(
      () => library.value.scripts.find((s) => s.id === library.value.activeId) ?? library.value.scripts[0],
    );
    const source = computed({
      get: () => activeScript.value?.source ?? '',
      set: (value) => {
        const current = activeScript.value;
        if (!current) return;
        library.value = updateSource(library.value, current.id, value);
      },
    });
    const activeId = computed(() => library.value.activeId);
    const consoleEntries = computed(() => outputs.value[activeId.value] ?? []);

    function selectTab(id) {
      if (renamingId.value && renamingId.value !== id) commitRename();
      library.value = setActive(library.value, id);
    }

    function addNewScript() {
      if (renamingId.value) commitRename();
      library.value = addScript(library.value);
    }

    function deleteScript() {
      const id = library.value.activeId;
      const name = activeScript.value?.name ?? '';
      // The core keeps the library non-empty: deleting the only tab resets it.
      const isLast = library.value.scripts.length === 1;
      const message = isLast
        ? 'This is your only script. Reset it to the example script?'
        : `Delete "${name}"? Its source cannot be recovered.`;
      if (!window.confirm(message)) return;
      library.value = removeScript(library.value, id);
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
      renameDraft.value = library.value.scripts.find((s) => s.id === id)?.name ?? '';
    }

    function commitRename() {
      if (!renamingId.value) return;
      library.value = renameScript(library.value, renamingId.value, renameDraft.value);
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
      const id = library.value.activeId;
      const name = activeScript.value?.name ?? '';
      if (!window.confirm(`Reset "${name}" to the example script?`)) return;
      const next = { ...library.value };
      next.scripts = library.value.scripts.map((s) =>
        s.id === id ? { ...s, source: STARTER_SOURCE } : s,
      );
      library.value = next;
      outputs.value = { ...outputs.value, [id]: [] };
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
        out = (await store.runScript(source.value)) ?? {};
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
      outputs.value = { ...outputs.value, [library.value.activeId]: entries };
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

    return {
      store,
      source,
      startResize,
      consoleEntries,
      // Expose the ref at the TOP level of the setup result so Vue
      // auto-unwraps it in the template. (Nested refs like
      // store.scriptRunning stay as Ref objects — always truthy!)
      scriptRunning: store.scriptRunning,
      // Same unwrapping rule: the width ref must sit at the top level
      // of the setup result for the template's :style binding.
      panelWidth: store.scriptPanelWidth,
      run,
      resetScript,
      formatScript,
      onEditorKeydown,
      // tabs / library management
      scripts: library,
      activeId,
      selectTab,
      addNewScript,
      deleteScript,
      renamingId,
      renameDraft,
      renameInputRef,
      startRename,
      commitRename,
      cancelRename,
      onRenameKeydown,
    };
  },

  template: `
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
        >{{ scriptRunning ? 'Running\u2026' : '\u25b6 Run' }}</button>
        <button type="button" class="script-panel__btn" title="Format code (Ctrl+Shift+F)" @click="formatScript">{ }</button>
        <button type="button" class="script-panel__btn" title="Reset this script to the example" @click="resetScript">\u21ba</button>
        <button type="button" class="script-panel__btn" title="Close panel" @click="store.toggleScriptPanel()">\u2715</button>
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
          <span v-else>{{ tab.name }}</span>
        </div>
        <button
          type="button"
          class="script-panel__tab script-panel__tab--add"
          title="New script"
          @click="addNewScript"
        >＋</button>
        <button
          type="button"
          class="script-panel__tab script-panel__tab--delete"
          :title="scripts.scripts.length === 1 ? 'Reset the only script' : 'Delete current script'"
          @click="deleteScript"
        >\u2715</button>
      </div>

      <ScriptEditor
        v-model="source"
        :disabled="scriptRunning"
        @keydown="onEditorKeydown"
      />

      <div class="script-panel__hint">
        sheet.getValue("A1") \u00b7 sheet.setValue("B2", v) \u00b7 sheet.getRange("A1:B10") \u00b7
        sheet.getData() \u00b7 sheet.setData(grid) \u00b7 sheet.selection \u00b7 console.log() \u00b7 top-level return
        <br />
        Utilities: sum \u00b7 average/avg \u00b7 min \u00b7 max \u00b7 count \u00b7 median \u00b7 indexOf \u00b7 includes \u00b7 unique \u00b7 flatten
      </div>

      <div class="script-panel__console">
        <p v-if="consoleEntries.length === 0" class="script-panel__placeholder">
          Output appears here. The script only sees a copy of the sheet \u2014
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
  `,
};

