<script setup>
/**
 * Toolbar.vue
 *
 * The application toolbar: menu dropdowns plus formatting toggles.
 * It contains no spreadsheet logic — every action is delegated to the
 * store exposed by useSpreadsheet(), and every piece of state it renders
 * (undo/redo availability, active styles) comes from the same store,
 * so the toolbar can never drift out of sync with the sheet.
 */
import { computed, ref, onMounted, onBeforeUnmount } from 'vue';
import AppMenu from './AppMenu.vue';
import { useSpreadsheet } from '../composables/useSpreadsheet.js';

const store = useSpreadsheet();
const { undoAvailable, redoAvailable, styleState, scriptPanelOpen } = store;

/* --- Colour pickers (fill / font colour) ------------------------- */

/** Which popover is open, if any: null | 'bg' | 'font'. */
const openPicker = ref(null);

/** A small Excel-ish starter palette for both pickers. */
const PALETTE = [
  '#000000', '#374151', '#7f1d1d', '#dc2626', '#ea580c', '#d97706',
  '#ca8a04', '#16a34a', '#059669', '#0d9488', '#0284c7', '#2563eb',
  '#4f46e5', '#7c3aed', '#c026d3', '#db2777', '#f87171', '#fdba74',
  '#fde047', '#bbf7d0', '#bae6fd', '#c7d2fe', '#ddd6fe', '#fbcfe8',
  '#ffffff', '#f3f4f6', '#d1d5db', '#9ca3af', '#6b7280', '#111827',
];

function togglePicker(kind) {
  openPicker.value = openPicker.value === kind ? null : kind;
}

/** Close the popover when clicking anywhere outside it. */
function onDocPointerDown(e) {
  if (openPicker.value && !e.target.closest('.toolbar__color')) {
    openPicker.value = null;
  }
}
onMounted(() => window.addEventListener('pointerdown', onDocPointerDown));
onBeforeUnmount(() => window.removeEventListener('pointerdown', onDocPointerDown));

function pickBg(color) {
  store.setBgColor(color);
}
function pickFontColor(color) {
  store.setFontColor(color);
}

const fileMenu = computed(() => [
  { id: 'new', title: 'New workbook', hint: '' },
  { id: 'divider', divider: true },
  { id: 'openWorkbook', title: 'Open Workbook…', hint: 'Ctrl+Shift+O' },
  { id: 'openCsv', title: 'Open CSV…', hint: 'Ctrl+O' },
  { id: 'dividerFile2', divider: true },
  { id: 'saveWorkbook', title: 'Save Workbook', hint: 'Ctrl+S' },
  { id: 'saveCsv', title: 'Save as CSV…', hint: '' },
  { id: 'dividerFile3', divider: true },
  { id: 'openJson', title: 'Import JSON…', hint: '' },
]);

const editMenu = computed(() => [
  { id: 'copy', title: 'Copy', hint: 'Ctrl+C' },
  { id: 'cut', title: 'Cut', hint: 'Ctrl+X' },
  { id: 'paste', title: 'Paste', hint: 'Ctrl+V' },
  { id: 'divider', divider: true },
  { id: 'undo', title: 'Undo', hint: 'Ctrl+Z', disabled: !undoAvailable.value },
  { id: 'redo', title: 'Redo', hint: 'Ctrl+Y', disabled: !redoAvailable.value },
]);

const insertMenu = computed(() => [
  { id: 'rowAbove', title: 'Insert row above', hint: 'Ctrl+8' },
  { id: 'rowBelow', title: 'Insert row below', hint: 'Ctrl+2' },
  { id: 'divider', divider: true },
  { id: 'colLeft', title: 'Insert column left', hint: 'Ctrl+4' },
  { id: 'colRight', title: 'Insert column right', hint: 'Ctrl+6' },
  { id: 'divider', divider: true },
  { id: 'cloneRowsDown', title: 'Clone row(s) down', hint: 'Alt+Shift+↓' },
  { id: 'cloneColsLeft', title: 'Clone column(s) left', hint: 'Alt+Shift+←' },
]);

const formatMenu = computed(() => [
  { id: 'bold', title: 'Bold', hint: 'Ctrl+B', disabled: false },
  { id: 'italic', title: 'Italic', hint: 'Ctrl+I', disabled: false },
  { id: 'underline', title: 'Underline', hint: 'Ctrl+U', disabled: false },
  { id: 'divider', divider: true },
  { id: 'alignLeft', title: 'Align left' },
  { id: 'alignCenter', title: 'Align center' },
  { id: 'alignRight', title: 'Align right' },
]);

/** Map menu item ids to store actions (single dispatch point). */
function onMenuSelect(id) {
  switch (id) {
    case 'new':
      if (window.confirm('Start a new workbook? Unsaved changes will be lost.')) {
        store.newWorkbook();
      }
      break;
    case 'openWorkbook': store.openWorkbookDialog(); break;
    case 'openCsv': store.importCsvDialog(); break;
    case 'saveWorkbook': store.saveWorkbookFile(); break;
    case 'saveCsv': store.exportCsv(); break;
    case 'openJson': store.importJsonDialog(); break;
    case 'copy': store.copySelection(); break;
    case 'cut': store.cutSelection(); break;
    case 'paste': store.pasteFromClipboard(); break;
    case 'undo': store.undo(); break;
    case 'redo': store.redo(); break;
    case 'rowAbove': store.insertRowAbove(); break;
    case 'rowBelow': store.insertRowBelow(); break;
    case 'colLeft': store.insertColumnLeft(); break;
    case 'colRight': store.insertColumnRight(); break;
    case 'cloneRowsDown': store.cloneRowsDown(); break;
    case 'cloneColsLeft': store.cloneColsLeft(); break;
    case 'bold': store.toggleBold(); break;
    case 'italic': store.toggleItalic(); break;
    case 'underline': store.toggleUnderline(); break;
    case 'alignLeft': store.setAlign('left'); break;
    case 'alignCenter': store.setAlign('center'); break;
    case 'alignRight': store.setAlign('right'); break;
    /* istanbul ignore next -- unreachable: menu items are defined above */
    default: break;
  }
}

/** Dispatch formatting-button clicks to the matching store action. */
const TOGGLE_ACTIONS = {
  bold: 'toggleBold',
  italic: 'toggleItalic',
  underline: 'toggleUnderline',
};
function onToggle(prop) {
  store[TOGGLE_ACTIONS[prop]]();
}
</script>

<template>
  <header class="toolbar">
    <div class="toolbar__brand" title="Vue Spreadsheet">▦ Vue&nbsp;Sheets</div>

    <nav class="toolbar__menus">
      <AppMenu label="File" :items="fileMenu" @select="onMenuSelect" />
      <AppMenu label="Edit" :items="editMenu" @select="onMenuSelect" />
      <AppMenu label="Insert" :items="insertMenu" @select="onMenuSelect" />
      <AppMenu label="Format" :items="formatMenu" @select="onMenuSelect" />
    </nav>

    <div class="toolbar__group" role="group" aria-label="Formatting">
      <button
        type="button"
        class="toolbar__btn"
        :class="{ 'is-active': styleState.bold }"
        title="Bold (Ctrl+B)"
        @click="onToggle('bold')"
      ><b>B</b></button>
      <button
        type="button"
        class="toolbar__btn toolbar__btn--italic"
        :class="{ 'is-active': styleState.italic }"
        title="Italic (Ctrl+I)"
        @click="onToggle('italic')"
      >I</button>
      <button
        type="button"
        class="toolbar__btn toolbar__btn--underline"
        :class="{ 'is-active': styleState.underline }"
        title="Underline (Ctrl+U)"
        @click="onToggle('underline')"
      >U</button>

      <div class="toolbar__color">
        <button
          type="button"
          class="toolbar__btn toolbar__btn--color"
          :class="{ 'is-open': openPicker === 'bg' }"
          title="Fill colour"
          @click="togglePicker('bg')"
        ><span class="toolbar__fill" :style="{ background: styleState.bg || 'transparent' }"></span>▾</button>
        <div v-if="openPicker === 'bg'" class="toolbar__palette" @pointerdown.stop>
          <div class="toolbar__palette-grid">
            <button
              v-for="swatch in PALETTE"
              :key="swatch"
              type="button"
              class="toolbar__swatch"
              :class="{ 'is-active': styleState.bg === swatch }"
              :style="{ background: swatch }"
              :title="swatch"
              @click="pickBg(swatch)"
            ></button>
          </div>
          <label class="toolbar__palette-custom">
            Custom
            <input
              type="color"
              :value="styleState.bg || '#ffffff'"
              @input="pickBg($event.target.value)"
            />
          </label>
          <button
            type="button"
            class="toolbar__palette-clear"
            @click="pickBg(null); openPicker = null"
          >No fill</button>
        </div>
      </div>

      <div class="toolbar__color">
        <button
          type="button"
          class="toolbar__btn toolbar__btn--color"
          :class="{ 'is-open': openPicker === 'font' }"
          title="Font colour"
          @click="togglePicker('font')"
        >A<span class="toolbar__fontbar" :style="{ background: styleState.color || '#1f2937' }"></span>▾</button>
        <div v-if="openPicker === 'font'" class="toolbar__palette" @pointerdown.stop>
          <div class="toolbar__palette-grid">
            <button
              v-for="swatch in PALETTE"
              :key="swatch"
              type="button"
              class="toolbar__swatch"
              :class="{ 'is-active': styleState.color === swatch }"
              :style="{ background: swatch }"
              :title="swatch"
              @click="pickFontColor(swatch)"
            ></button>
          </div>
          <label class="toolbar__palette-custom">
            Custom
            <input
              type="color"
              :value="styleState.color || '#1f2937'"
              @input="pickFontColor($event.target.value)"
            />
          </label>
          <button
            type="button"
            class="toolbar__palette-clear"
            @click="pickFontColor(null); openPicker = null"
          >Default colour</button>
        </div>
      </div>

    </div>

    <div class="toolbar__group">
      <button
        type="button"
        class="toolbar__btn"
        :disabled="!undoAvailable"
        title="Undo (Ctrl+Z)"
        @click="store.undo()"
      >↶</button>
      <button
        type="button"
        class="toolbar__btn"
        :disabled="!redoAvailable"
        title="Redo (Ctrl+Y)"
        @click="store.redo()"
      >↷</button>
    </div>

    <div class="toolbar__group">
      <button
        type="button"
        class="toolbar__btn toolbar__btn--script"
        :class="{ 'is-active': scriptPanelOpen }"
        title="Toggle script panel"
        @click="store.toggleScriptPanel()"
      >&lt;/&gt;</button>
    </div>
  </header>
</template>
