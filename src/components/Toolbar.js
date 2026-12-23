/**
 * components/Toolbar.js
 *
 * The application toolbar: menu dropdowns plus formatting toggles.
 * It contains no spreadsheet logic — every action is delegated to the
 * store exposed by useSpreadsheet(), and every piece of state it renders
 * (undo/redo availability, active styles) comes from the same store,
 * so the toolbar can never drift out of sync with the sheet.
 */
import { computed } from 'vue';
import AppMenu from './AppMenu.js';
import { useSpreadsheet } from '../composables/useSpreadsheet.js';

export default {
  name: 'AppToolbar',
  components: { AppMenu },

  setup() {
    const store = useSpreadsheet();
    const { undoAvailable, redoAvailable, styleState, scriptPanelOpen } = store;

    const fileMenu = computed(() => [
      { id: 'new', title: 'New workbook', hint: '' },
      { id: 'divider', divider: true },
      { id: 'openCsv', title: 'Open CSV…', hint: 'Ctrl+O' },
      { id: 'saveCsv', title: 'Save as CSV…', hint: 'Ctrl+S' },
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
      { id: 'rowAbove', title: 'Insert row above' },
      { id: 'rowBelow', title: 'Insert row below' },
      { id: 'divider', divider: true },
      { id: 'colLeft', title: 'Insert column left' },
      { id: 'colRight', title: 'Insert column right' },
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
        case 'openCsv': store.importCsvDialog(); break;
        case 'saveCsv': store.exportCsv(); break;
        case 'copy': store.copySelection(); break;
        case 'cut': store.cutSelection(); break;
        case 'paste': store.pasteFromClipboard(); break;
        case 'undo': store.undo(); break;
        case 'redo': store.redo(); break;
        case 'rowAbove': store.insertRowAbove(); break;
        case 'rowBelow': store.insertRowBelow(); break;
        case 'colLeft': store.insertColumnLeft(); break;
        case 'colRight': store.insertColumnRight(); break;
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

    return {
      store,
      styleState,
      undoAvailable,
      redoAvailable,
      scriptPanelOpen,
      fileMenu,
      editMenu,
      insertMenu,
      formatMenu,
      onMenuSelect,
      onToggle,
    };
  },

  template: `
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
  `,
};
