<script setup>
/**
 * SheetTabs.vue — Excel-style worksheet tab bar.
 *
 * Dumb view over the store: renders one tab per sheet, click to switch,
 * double-click (or context menu) to rename, "+" to add a sheet. All sheet
 * mutation goes through store actions so history/undo stays centralized.
 */
import { ref, nextTick, onMounted, onBeforeUnmount } from 'vue';
import { useSpreadsheet } from '../composables/useSpreadsheet.js';

const store = useSpreadsheet();

const sheets = store.sheets;
const activeId = store.activeId;

// --- rename (inline) ---------------------------------------------------
const renamingId = ref(null);
const renameDraft = ref('');
const renameInput = ref(null);

// The rename input lives inside a v-for, where a string ref would collect
// into an array. A function ref keeps it a plain element (only one input is
// ever rendered at a time).
function setRenameRef(el) {
  renameInput.value = el || null;
}

async function startRename(id) {
  renamingId.value = id;
  const sheet = sheets.value.find((s) => s.id === id);
  renameDraft.value = sheet ? sheet.name : '';
  await nextTick();
  renameInput.value?.select();
}

function commitRename() {
  const id = renamingId.value;
  renamingId.value = null;
  if (id != null) store.renameSheet(id, renameDraft.value);
}

function cancelRename() {
  renamingId.value = null;
}

function onRenameKey(event) {
  if (event.key === 'Enter') commitRename();
  else if (event.key === 'Escape') cancelRename();
}

// --- add menu --------------------------------------------------------------
// The single "+" button opens a small menu with the two creation actions
// (worksheet / dashboard). Positioned above the tab bar via fixed coords.
const addMenu = ref({ show: false, x: 0, y: 0 });

function toggleAddMenu(event) {
  if (addMenu.value.show) {
    addMenu.value.show = false;
    return;
  }
  const rect = event.currentTarget.getBoundingClientRect();
  addMenu.value = {
    show: true,
    x: Math.max(8, rect.left),
    y: Math.max(8, rect.top - 8), // bottom-anchored via transform in CSS
  };
}

function onAddMenuAction(action) {
  addMenu.value.show = false;
  if (action === 'sheet') store.addSheet();
  else store.addDashboardSheet();
}

// --- context menu --------------------------------------------------------
const ctx = ref({ show: false, x: 0, y: 0, id: null });

function onTabContext(event, id) {
  event.preventDefault();
  const margin = 8;
  ctx.value = {
    show: true,
    x: Math.max(margin, Math.min(event.clientX, window.innerWidth - 200)),
    y: Math.max(margin, Math.min(event.clientY, window.innerHeight - 180)),
    id,
  };
}

function closeCtx() {
  ctx.value.show = false;
}

function onCtxAction(action) {
  const id = ctx.value.id;
  switch (action) {
    case 'rename': startRename(id); break;
    case 'delete': store.deleteSheet(id); break;
    case 'moveLeft': store.moveSheet(id, -1); break;
    case 'moveRight': store.moveSheet(id, 1); break;
    /* istanbul ignore next -- unreachable: actions come from the template */
    default: break;
  }
  closeCtx();
}

function closeAddMenu() {
  addMenu.value.show = false;
}

function onDocumentPointerDown(event) {
  if (ctx.value.show && !event.target.closest('.st-ctx')) closeCtx();
  if (addMenu.value.show && !event.target.closest('.st-add-menu, .st-add')) closeAddMenu();
}

function closeMenus() {
  closeCtx();
  closeAddMenu();
}

onMounted(() => {
  document.addEventListener('pointerdown', onDocumentPointerDown);
  window.addEventListener('resize', closeMenus);
});

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocumentPointerDown);
  window.removeEventListener('resize', closeMenus);
});

// --- tab click ------------------------------------------------------------
function onTabClick(id) {
  if (renamingId.value === id) return;
  store.setActiveSheet(id);
}
</script>

<template>
  <div class="st-bar">
    <div class="st-tabs">
      <div
        v-for="s in sheets"
        :key="s.id"
        class="st-tab"
        :class="{ 'st-tab--active': s.id === activeId }"
        :title="s.name"
        @click="onTabClick(s.id)"
        @dblclick="startRename(s.id)"
        @contextmenu="onTabContext($event, s.id)"
      >
        <input
          v-if="renamingId === s.id"
          :ref="setRenameRef"
          v-model="renameDraft"
          class="st-tab__input"
          @blur="commitRename"
          @keydown="onRenameKey"
          @click.stop
        />
        <span v-else class="st-tab__name">
          <span v-if="s.type === 'dashboard'" class="st-tab__dash" title="Dashboard">▦</span>
          {{ s.name }}
        </span>
        <button
          v-if="sheets.length > 1"
          type="button"
          class="st-tab__close"
          title="Delete sheet"
          aria-label="Delete sheet"
          @click.stop="store.deleteSheet(s.id)"
          @dblclick.stop
        >×</button>
      </div>
    </div>

    <button
      type="button"
      class="st-add"
      title="Add sheet or dashboard"
      aria-haspopup="menu"
      :aria-expanded="addMenu.show"
      @click="toggleAddMenu"
    >+</button>

    <div
      v-if="addMenu.show"
      class="st-ctx st-add-menu"
      role="menu"
      :style="{ left: addMenu.x + 'px', top: addMenu.y + 'px' }"
    >
      <button type="button" class="st-ctx__item" role="menuitem" @click="onAddMenuAction('sheet')">
        <span class="st-add-menu__icon">▤</span> Add sheet
      </button>
      <button type="button" class="st-ctx__item" role="menuitem" @click="onAddMenuAction('dashboard')">
        <span class="st-add-menu__icon st-add-menu__icon--dash">▦</span> Add dashboard
      </button>
    </div>

    <div
      v-if="ctx.show"
      class="st-ctx"
      :style="{ left: ctx.x + 'px', top: ctx.y + 'px' }"
    >
      <button type="button" class="st-ctx__item" @click="onCtxAction('rename')">
        Rename
      </button>
      <button type="button" class="st-ctx__item" @click="onCtxAction('moveLeft')">
        Move left
      </button>
      <button type="button" class="st-ctx__item" @click="onCtxAction('moveRight')">
        Move right
      </button>
      <div class="st-ctx__divider"></div>
      <button
        type="button"
        class="st-ctx__item st-ctx__item--danger"
        :disabled="sheets.length <= 1"
        @click="onCtxAction('delete')"
      >
        Delete sheet
      </button>
    </div>
  </div>
</template>
