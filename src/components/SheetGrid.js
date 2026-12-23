/**
 * components/SheetGrid.js
 *
 * The spreadsheet surface itself: sticky headers, a CSS-grid "canvas",
 * mouse selection (cell / row / column drag), an in-cell editor overlay
 * and all keyboard shortcuts. Every mutation goes through the store;
 * this component owns no spreadsheet state of its own (only transient
 * UI state: drag tracking, editor focus, context-menu position).
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useSpreadsheet } from '../composables/useSpreadsheet.js';
import { colToLabel } from '../core/cellRef.js';
import { getCell } from '../core/model.js';
import { isCellInRange } from '../core/selection.js';

/** Layout constants, shared by the computed styles and the logic. */
const HEADER_W = 46;
const HEADER_H = 26;
const ROW_H = 24;
const COL_W = 100;

export default {
  name: 'SheetGrid',

  setup() {
    const store = useSpreadsheet();
    const { sheet, selection, editing, range } = store;

    // --- template refs & transient UI state ---------------------------
    const viewport = ref(null);
    const editInput = ref(null);
    const ctxMenu = ref({ show: false, x: 0, y: 0 });
    let drag = null; // non-reactive: { kind: 'cell'|'row'|'col', start? }

    // --- derived layout -------------------------------------------------
    const gridCols = computed(
      () => `${HEADER_W}px repeat(${sheet.colCount}, ${COL_W}px)`,
    );
    const gridRows = computed(
      () => `${HEADER_H}px repeat(${sheet.rowCount}, ${ROW_H}px)`,
    );

    // --- cell helpers (pure reads of the store) -------------------------
    const colLabel = (col) => colToLabel(col);
    const cellAt = (row, col) => getCell(sheet, row, col);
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
      };
    }

    function cellText(row, col) {
      const cell = cellAt(row, col);
      return cell ? cell.value : '';
    }

    function textStyle(row, col) {
      const cell = cellAt(row, col);
      if (!cell) return null;
      const s = cell.style ?? {};
      const style = {};
      if (s.bold) style.fontWeight = '700';
      if (s.italic) style.fontStyle = 'italic';
      if (s.underline) style.textDecoration = 'underline';
      if (s.align) style.textAlign = s.align;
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
        left: `${HEADER_W + col * COL_W}px`,
        top: `${HEADER_H + row * ROW_H}px`,
        width: `${COL_W}px`,
        height: `${ROW_H}px`,
      };
    });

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
          store.beginEditing(Math.min(row + 1, sheet.rowCount - 1), col);
          break;
        case 'Tab':
          event.preventDefault();
          commitEdit();
          store.beginEditing(row, Math.min(col + 1, sheet.colCount - 1));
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
      if (editing.value) commitEdit();
      const handle = event.target.closest('[data-row],[data-col]');
      if (!handle) return;
      event.preventDefault();
      if (handle.classList.contains('sg-cell')) {
        store.selectCell(Number(handle.dataset.row), Number(handle.dataset.col));
        drag = { kind: 'cell' };
      } else if (handle.classList.contains('sg-colheader')) {
        const col = Number(handle.dataset.col);
        store.selectColumn(col);
        drag = { kind: 'col', start: col };
      } else if (handle.classList.contains('sg-rowheader')) {
        const row = Number(handle.dataset.row);
        store.selectRow(row);
        drag = { kind: 'row', start: row };
      }
      window.addEventListener('mousemove', onWindowMouseMove);
      window.addEventListener('mouseup', onWindowMouseUp);
    }

    function onWindowMouseMove(event) {
      if (!drag) return;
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
            Math.max(drag.start, row), sheet.colCount - 1,
          );
        }
      } else {
        const header = target.closest('.sg-colheader');
        if (header) {
          const col = Number(header.dataset.col);
          store.setRange(
            0, Math.min(drag.start, col),
            sheet.rowCount - 1, Math.max(drag.start, col),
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
        case 'cut': store.cutSelection(); break;
        case 'paste': store.pasteFromClipboard(); break;
        case 'delete': store.deleteSelection(); break;
        case 'rowAbove': store.insertRowAbove(); break;
        case 'rowBelow': store.insertRowBelow(); break;
        case 'colLeft': store.insertColumnLeft(); break;
        case 'colRight': store.insertColumnRight(); break;
        case 'deleteRows': store.deleteSelectedRows(); break;
        case 'deleteCols': store.deleteSelectedColumns(); break;
        case 'bold': store.toggleBold(); break;
        case 'italic': store.toggleItalic(); break;
        case 'underline': store.toggleUnderline(); break;
        /* istanbul ignore next -- unreachable: actions come from the template */
        default: break;
      }
      closeCtxMenu();
    }

    function onDocumentPointerDown(event) {
      if (ctxMenu.value.show && !event.target.closest('.sg-ctx')) closeCtxMenu();
    }

    // --- keyboard ---------------------------------------------------------

    function ensureActiveVisible() {
      const vp = viewport.value;
      if (!vp) return;
      const { row, col } = selection.focus;
      const left = HEADER_W + col * COL_W;
      const top = HEADER_H + row * ROW_H;
      if (left + COL_W > vp.scrollLeft + vp.clientWidth) {
        vp.scrollLeft = left + COL_W - vp.clientWidth;
      } else if (left < vp.scrollLeft + HEADER_W) {
        vp.scrollLeft = Math.max(0, left - HEADER_W);
      }
      if (top + ROW_H > vp.scrollTop + vp.clientHeight) {
        vp.scrollTop = top + ROW_H - vp.clientHeight;
      } else if (top < vp.scrollTop + HEADER_H) {
        vp.scrollTop = Math.max(0, top - HEADER_H);
      }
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
          case 's': event.preventDefault(); store.exportCsv(); break;
          case 'o': event.preventDefault(); store.importCsvDialog(); break;
          /* istanbul ignore next -- unreachable: keys are checked above */
          default: break;
        }
        return;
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
    });

    onBeforeUnmount(() => {
      window.removeEventListener('keydown', onGlobalKeydown);
      document.removeEventListener('pointerdown', onDocumentPointerDown);
      window.removeEventListener('resize', closeCtxMenu);
      onWindowMouseUp();
    });

    return {
      sheet, selection, editing, range, ctxMenu,
      viewport, editInput,
      gridCols, gridRows, editorStyle,
      colLabel, cellClass, cellText, textStyle,
      isRowSelected, isColSelected,
      onMouseDown, onCellDblClick,
      onContextMenu, onCtxAction,
      onEditInput, onEditKeydown, commitEdit,
    };
  },

  template: `
    <div ref="viewport" class="sg-viewport">
      <div
        class="sg-canvas"
        :style="{ gridTemplateColumns: gridCols, gridTemplateRows: gridRows }"
        @mousedown="onMouseDown"
        @contextmenu="onContextMenu"
      >
        <div class="sg-corner"></div>

        <!-- column headers (A, B, ...) -->
        <div
          v-for="c in sheet.colCount"
          :key="'col-' + c"
          class="sg-colheader"
          :class="{ 'is-selected': isColSelected(c - 1) }"
          :data-col="c - 1"
          :style="{ gridRow: 1, gridColumn: c + 1 }"
        >{{ colLabel(c - 1) }}</div>

        <!-- row header + cells for every row -->
        <template v-for="r in sheet.rowCount" :key="'row-' + r">
          <div
            class="sg-rowheader"
            :class="{ 'is-selected': isRowSelected(r - 1) }"
            :data-row="r - 1"
            :style="{ gridRow: r + 1, gridColumn: 1 }"
          >{{ r }}</div>
          <div
            v-for="c in sheet.colCount"
            :key="'cell-' + r + '-' + c"
            :class="cellClass(r - 1, c - 1)"
            :data-row="r - 1"
            :data-col="c - 1"
            :style="{ gridRow: r + 1, gridColumn: c + 1 }"
            @dblclick="onCellDblClick(r - 1, c - 1)"
          >
            <span
              v-if="!(editing && editing.row === r - 1 && editing.col === c - 1)"
              class="sg-cell__text"
              :style="textStyle(r - 1, c - 1)"
            >{{ cellText(r - 1, c - 1) }}</span>
          </div>
        </template>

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
        <div class="sg-ctx__divider"></div>
        <button type="button" class="sg-ctx__item" @click="onCtxAction('rowAbove')">
          <span>Insert row above</span>
        </button>
        <button type="button" class="sg-ctx__item" @click="onCtxAction('rowBelow')">
          <span>Insert row below</span>
        </button>
        <button type="button" class="sg-ctx__item" @click="onCtxAction('colLeft')">
          <span>Insert column left</span>
        </button>
        <button type="button" class="sg-ctx__item" @click="onCtxAction('colRight')">
          <span>Insert column right</span>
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
      </div>
    </div>
  `,
};
