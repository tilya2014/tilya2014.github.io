<script setup>
/**
 * DashboardSurface.vue — view + visual builder for dashboard sheets.
 *
 * Two modes:
 *   • Runtime (default): widgets render live — inputs, selects, buttons
 *     that run scripts, and Chart.js charts.
 *   • Edit mode: widgets become static previews that can be dragged
 *     (move) and resized (corner handle) on the 12-column grid, with
 *     selection, a settings side panel (WidgetPanel), keyboard delete
 *     (Del/Backspace) and free-spot placement for new widgets.
 *
 * Layout mutations go through store actions — one undo step per drag /
 * resize commit (not per pixel), and geometry is clamped to the grid.
 * The raw JSON editor stays available as the power-user path.
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useSpreadsheet } from '../../composables/useSpreadsheet.js';
import {
  DASH_COLS, DASH_ROW_PX, DASH_MIN_W, DASH_MIN_H, WIDGET_TYPES,
  makeWidget, findFreeSpot, gridDeltaFromPixels,
} from '../../core/dashboard.js';
import WidgetView from './WidgetView.vue';
import WidgetPanel from './WidgetPanel.vue';

const store = useSpreadsheet();
const dash = computed(() => store.dashboardSheet.value);

/* --- modes ----------------------------------------------------------- */
const editMode = ref(false);
const jsonEditing = ref(false);

function toggleEdit() {
  editMode.value = !editMode.value;
  if (!editMode.value) jsonEditing.value = false;
}

/* --- selection + settings panel --------------------------------------- */
// The settings panel is always visible while a widget is selected in the
// builder — there is no separate open/close toggle.
const selectedId = ref(null);
const selectedWidget = computed(
  () => dash.value?.widgets.find((w) => w.id === selectedId.value) ?? null,
);

// Switching dashboards clears the selection.
watch(() => dash.value?.id, () => {
  selectedId.value = null;
});

function selectWidget(w) {
  selectedId.value = w.id;
}
function closePanel() { selectedId.value = null; }

function removeWidget(id) {
  store.removeDashboardWidget(dash.value.id, id);
  if (selectedId.value === id) selectedId.value = null;
}

/* --- keyboard: Del removes selection, Esc deselects ------------------- */
function onKeydown(e) {
  if (!editMode.value) return;
  if (e.key === 'Escape') {
    selectedId.value = null;
    return;
  }
  const t = e.target;
  const inField = t instanceof HTMLElement &&
    (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' ||
     t.tagName === 'SELECT' || t.isContentEditable);
  if (inField) return;
  if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId.value) {
    e.preventDefault();
    removeWidget(selectedId.value);
  }
}
watch(editMode, (on) => {
  if (on) {
    window.addEventListener('keydown', onKeydown);
  } else {
    window.removeEventListener('keydown', onKeydown);
    selectedId.value = null;
  }
});

/* --- drag / resize ---------------------------------------------------- */
const surfaceEl = ref(null);
// drag = { id, mode: 'move'|'resize', startX, startY, start:{x,y,w,h}, colW }
const drag = ref(null);
// preview = live {x,y,w,h} while dragging; committed on pointerup.
const preview = ref(null);

function onPointerDown(e, w, mode) {
  if (!editMode.value || e.button !== 0) return;
  e.preventDefault();
  e.stopPropagation();
  selectedId.value = w.id;
  const colW = (surfaceEl.value?.getBoundingClientRect().width ?? 0) / DASH_COLS;
  drag.value = {
    id: w.id, mode,
    startX: e.clientX, startY: e.clientY,
    start: { x: w.x, y: w.y, w: w.w, h: w.h },
    colW,
  };
  preview.value = { x: w.x, y: w.y, w: w.w, h: w.h };
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
}

function onPointerMove(e) {
  const d = drag.value;
  if (!d) return;
  const { dx, dy } = gridDeltaFromPixels(
    e.clientX - d.startX, e.clientY - d.startY, d.colW, DASH_ROW_PX,
  );
  if (d.mode === 'move') {
    preview.value = {
      x: Math.min(Math.max(0, d.start.x + dx), DASH_COLS - d.start.w),
      y: Math.max(0, d.start.y + dy),
      w: d.start.w,
      h: d.start.h,
    };
  } else {
    preview.value = {
      x: d.start.x,
      y: d.start.y,
      w: Math.min(Math.max(DASH_MIN_W, d.start.w + dx), DASH_COLS - d.start.x),
      h: Math.min(Math.max(DASH_MIN_H, d.start.h + dy), 40),
    };
  }
}

function onPointerUp() {
  window.removeEventListener('pointermove', onPointerMove);
  window.removeEventListener('pointerup', onPointerUp);
  const d = drag.value;
  const p = preview.value;
  drag.value = null;
  preview.value = null;
  if (!d || !p) return;
  // A click without movement must not create a history step.
  if (p.x === d.start.x && p.y === d.start.y &&
      p.w === d.start.w && p.h === d.start.h) return;
  store.updateDashboardWidget(dash.value.id, d.id, { x: p.x, y: p.y, w: p.w, h: p.h });
}

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown);
  window.removeEventListener('pointermove', onPointerMove);
  window.removeEventListener('pointerup', onPointerUp);
});

/* --- quick add --------------------------------------------------------- */
const addMenuOpen = ref(false);

function quickAdd(type) {
  addMenuOpen.value = false;
  const base = makeWidget(type);
  if (editMode.value) {
    // Builder: drop into the first free grid slot and open its settings.
    const spot = findFreeSpot(dash.value, base.w, base.h);
    const w = store.addDashboardWidget(dash.value.id, { ...base, x: spot.x, y: spot.y });
    if (w) selectedId.value = w.id;
    return;
  }
  // Runtime: stack below everything (previous behavior).
  const widgets = dash.value?.widgets ?? [];
  const y = widgets.reduce((max, w) => Math.max(max, w.y + w.h), 0);
  store.addDashboardWidget(dash.value.id, { ...base, y });
}

/* --- JSON editor (power-user path) ------------------------------------- */
const draft = ref('[]');
const jsonError = ref('');

function openEditor() {
  draft.value = JSON.stringify(dash.value?.widgets ?? [], null, 2);
  jsonError.value = '';
  jsonEditing.value = true;
}

function cancelEditor() {
  jsonEditing.value = false;
  jsonError.value = '';
}

function applyEditor() {
  let parsed;
  try {
    parsed = JSON.parse(draft.value);
  } catch (err) {
    jsonError.value = `Invalid JSON: ${err.message}`;
    return;
  }
  if (!Array.isArray(parsed)) {
    jsonError.value = 'The dashboard JSON must be an array of widgets.';
    return;
  }
  store.updateDashboardWidgets(dash.value.id, parsed); // sanitizes
  jsonEditing.value = false;
  jsonError.value = '';
}

/* --- grid styles -------------------------------------------------------- */
const surfaceStyle = computed(() => ({
  gridTemplateColumns: `repeat(${DASH_COLS}, 1fr)`,
  gridAutoRows: `${DASH_ROW_PX}px`,
}));

function widgetStyle(w) {
  const g = drag.value?.id === w.id && preview.value ? preview.value : w;
  return {
    gridColumn: `${g.x + 1} / span ${g.w}`,
    gridRow: `${g.y + 1} / span ${g.h}`,
  };
}

function previewLabel(w) {
  return w.title || w.text || w.label || w.control || w.type;
}
</script>

<template>
  <div v-if="dash" class="dash">
    <div class="dash__bar">
      <span class="dash__hint">
        {{ editMode
          ? 'Edit mode — drag to move, corner handle to resize, Del removes'
          : 'Dashboard' }}
      </span>
      <div class="dash__add">
        <button class="dash__btn" @click="addMenuOpen = !addMenuOpen">+ Widget</button>
        <div v-if="addMenuOpen" class="dash__add-menu" @click="addMenuOpen = false">
          <button v-for="t in WIDGET_TYPES" :key="t" class="dash__add-item" @click="quickAdd(t)">
            {{ t }}
          </button>
        </div>
      </div>
      <button class="dash__btn" :class="{ 'dash__btn--primary': editMode }" @click="toggleEdit">
        {{ editMode ? 'Done' : 'Edit layout' }}
      </button>
      <button v-if="!jsonEditing && !editMode" class="dash__btn" @click="openEditor">
        Edit JSON
      </button>
      <template v-if="jsonEditing">
        <button class="dash__btn dash__btn--primary" @click="applyEditor">Apply</button>
        <button class="dash__btn" @click="cancelEditor">Cancel</button>
      </template>
    </div>

    <div v-if="jsonEditing" class="dash__editor">
      <textarea
        v-model="draft"
        class="dash__textarea"
        spellcheck="false"
        placeholder='[ { "type": "text", "text": "Hello" } ]'
      />
      <p v-if="jsonError" class="dash__error">{{ jsonError }}</p>
    </div>

    <div v-else class="dash-body" :class="{ 'dash-body--panel': !!selectedWidget }">
      <div
        ref="surfaceEl"
        class="dash__surface"
        :class="{ 'dash__surface--editing': editMode }"
        :style="surfaceStyle"
      >
        <div
          v-for="w in dash.widgets"
          :key="w.id"
          class="dash__widget"
          :class="{
            'dash__widget--selected': editMode && selectedId === w.id,
            'dash__widget--dragging': drag && drag.id === w.id,
          }"
          :style="widgetStyle(w)"
          @pointerdown="editMode && onPointerDown($event, w, 'move')"
        >
          <WidgetView v-if="!editMode" :widget="w" :sheet-id="dash.id" />
          <div v-else class="dash__preview">
            <span class="dash__preview-type">{{ w.type }}</span>
            <span class="dash__preview-label">{{ previewLabel(w) }}</span>
          </div>

          <template v-if="editMode">
            <div class="dash__tools" @pointerdown.stop>
              <button class="dash__tool" title="Settings" @click.stop="selectWidget(w)">⚙</button>
              <button
                class="dash__tool dash__tool--danger"
                title="Delete widget"
                @click.stop="removeWidget(w.id)"
              >✕</button>
            </div>
            <div
              class="dash__handle"
              title="Resize"
              @pointerdown.stop="onPointerDown($event, w, 'resize')"
            />
          </template>
        </div>

        <p v-if="!dash.widgets.length" class="dash__empty">
          {{ editMode
            ? 'Empty dashboard — use “+ Widget” to add content, then drag it into place.'
            : 'This dashboard is empty. Use “+ Widget” or “Edit JSON” to add content.' }}
        </p>
      </div>

      <WidgetPanel
        v-if="selectedWidget"
        :widget="selectedWidget"
        :sheet-id="dash.id"
        @close="closePanel"
        @delete="removeWidget(selectedWidget.id)"
      />
    </div>
  </div>
</template>
