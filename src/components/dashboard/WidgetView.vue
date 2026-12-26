<script setup>
/**
 * WidgetView.vue — renders ONE dashboard widget of any type.
 *
 * Knows how each widget type behaves at runtime:
 *   - text   — plain multi-line text
 *   - table  — resolves its binding against the workbook sheets
 *   - chart  — binding (or a control holding JSON) feeds ChartWidget
 *   - input / select / checkbox — edit a named control (stored on the widget)
 *   - button — run a library script; the script sees all controls
 *
 * All mutations go through the store (updateDashboardWidget /
 * setControlValue / runDashboardScript) so history, persistence and
 * the script sandbox stay in one place. No layout logic lives here.
 */
import { computed, ref } from 'vue';
import { useSpreadsheet } from '../../composables/useSpreadsheet.js';
import { resolveBinding, resolveCellBinding } from '../../core/dashboard.js';
import ChartWidget from './ChartWidget.vue';

const props = defineProps({
  widget: { type: Object, required: true },
  sheetId: { type: String, required: true },
});

const store = useSpreadsheet();

/* --- binding resolution (table/chart) ------------------------------ */
const bound = computed(() =>
  resolveBinding(props.widget.binding, store.sheets.value));

/**
 * Chart data: prefer the binding; else a control whose value is JSON
 * ({ labels, values } or a bare array of numbers) so scripts can feed
 * charts through controls.
 */
const chartData = computed(() => {
  const w = props.widget;
  const fromBinding = bound.value;
  if (fromBinding && fromBinding.rows.length > 0) {
    const labels = fromBinding.rows.map((r) => r[0]);
    const datasets = [];
    for (let c = 1; c < (fromBinding.headers.length || fromBinding.rows[0].length); c++) {
      datasets.push({
        label: fromBinding.headers[c] || `Series ${c}`,
        values: fromBinding.rows.map((r) => {
          const n = Number(String(r[c] ?? '').replace(/[,\s%]/g, ''));
          return Number.isFinite(n) ? n : 0;
        }),
      });
    }
    if (datasets.length) return { labels, datasets };
  }
  // Control-fed fallback: read the live value of the named control.
  const parsed = parseChartData(controlValue(w.control));
  return parsed ?? { labels: [], datasets: [] };
});

/** Live value of a named control on this dashboard (first widget wins).
 *  Cell-bound widgets report their bound cell's live value. */
function controlValue(name) {
  if (!name) return '';
  const sheet = store.sheets.value.find((s) => s.id === props.sheetId);
  const w = (sheet?.widgets ?? []).find(
    (x) => (x.type === 'input' || x.type === 'select' || x.type === 'checkbox') && x.control === name,
  );
  return w ? widgetLiveValue(w) : '';
}

/**
 * Live display value of an input/select widget: the bound cell's value
 * when a valid cell binding exists, otherwise the stored widget value.
 * Reactive — grid edits to the bound cell update the control live.
 */
const liveValue = computed(() => widgetLiveValue(props.widget));

function widgetLiveValue(w) {
  const boundCell = resolveCellBinding(w.binding, store.sheets.value);
  if (boundCell) return String(boundCell.value ?? '');
  return w.value ?? '';
}

function parseChartData(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  try {
    const v = JSON.parse(text);
    if (Array.isArray(v) && v.every((x) => typeof x === 'number')) {
      return { labels: v.map((_, i) => String(i + 1)), datasets: [{ label: '', values: v }] };
    }
    if (v && typeof v === 'object' && Array.isArray(v.values)) {
      return {
        labels: Array.isArray(v.labels) ? v.labels.map(String) : v.values.map((_, i) => String(i + 1)),
        datasets: [{ label: String(v.label ?? ''), values: v.values.map(Number) }],
      };
    }
  } catch { /* not JSON — ignore */ }
  return null;
}

/* --- controls (input/select) ---------------------------------------- */
/** Options for the select, plus the live bound value if it isn't listed,
 *  so a cell holding an unlisted value still displays instead of blank. */
const selectOptions = computed(() => {
  const opts = (Array.isArray(props.widget.options) ? props.widget.options : []).map(String);
  const v = liveValue.value;
  if (v && !opts.includes(v)) opts.push(v);
  return opts;
});

function onControlInput(event) {
  // One store action covers both paths: plain controls and cell-bound
  // widgets (which also write their bound cell — bidirectional sync).
  store.setWidgetValue(props.sheetId, props.widget.id, event.target.value);
}

/* --- checkbox --------------------------------------------------------- */
/** The string this widget writes when checked (default "true"). */
const checkedValue = computed(() =>
  props.widget.checkedValue == null ? 'true' : String(props.widget.checkedValue));

/**
 * Checked ⇔ the live value (bound cell when valid, else stored value)
 * equals the checked value. Empty → unchecked.
 */
const isChecked = computed(() => liveValue.value === checkedValue.value);

function onToggleCheckbox() {
  // Toggling writes the *other* state's value through the same
  // bidirectional path as inputs/selects (control sync + bound cell).
  store.setWidgetValue(
    props.sheetId, props.widget.id,
    isChecked.value ? String(props.widget.uncheckedValue ?? 'false') : checkedValue.value,
  );
}

/* --- button ---------------------------------------------------------- */
const running = ref(false);
const status = ref('');

// Script + target sheet are configured in the builder's settings panel
// (WidgetPanel) — view mode only shows the button and its run status.
async function runButton() {
  if (running.value) return;
  running.value = true;
  status.value = '';
  try {
    const result = await store.runDashboardScript(props.sheetId, props.widget.script, {
      targetSheet: props.widget.targetSheet || undefined,
    });
    if (result.error) {
      status.value = `✗ ${result.error.message}`;
    } else if (result.applied > 0) {
      status.value = `✓ wrote ${result.applied} cell${result.applied === 1 ? '' : 's'}`;
    } else {
      status.value = '✓ done';
    }
  } finally {
    running.value = false;
  }
}
</script>

<template>
  <div class="wdg" :class="`wdg--${widget.type}`">
    <!-- text ------------------------------------------------------------ -->
    <div v-if="widget.type === 'text'" class="wdg__text">{{ widget.text }}</div>

    <!-- table ------------------------------------------------------------- -->
    <div v-else-if="widget.type === 'table'" class="wdg__table-wrap">
      <div v-if="widget.title" class="wdg__title">{{ widget.title }}</div>
      <div v-if="bound" class="wdg__table-scroll">
        <table class="wdg__table">
          <thead>
            <tr><th v-for="(h, i) in bound.headers" :key="i">{{ h }}</th></tr>
          </thead>
          <tbody>
            <tr v-for="(row, ri) in bound.rows" :key="ri">
              <td v-for="(cell, ci) in row" :key="ci">{{ cell }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-else class="wdg__table-scroll"><div class="wdg__empty">No valid binding — set { sheet, range } in the widget JSON.</div></div>
    </div>

    <!-- chart ------------------------------------------------------------- -->
    <div v-else-if="widget.type === 'chart'" class="wdg__chart-wrap">
      <div v-if="widget.title" class="wdg__title">{{ widget.title }}</div>
      <div class="wdg__chart">
        <ChartWidget v-if="chartData.labels.length" :data="chartData" :chart-type="widget.chartType" />
        <div v-else class="wdg__empty">No chart data — bind a range or feed the “{{ widget.control || 'control' }}” control.</div>
      </div>
    </div>

    <!-- input ------------------------------------------------------------- -->
    <label v-else-if="widget.type === 'input'" class="wdg__field">
      <span v-if="widget.label" class="wdg__label">{{ widget.label }}</span>
      <input
        class="wdg__input"
        :type="widget.inputType || 'text'"
        :value="liveValue"
        :placeholder="widget.placeholder"
        @input="onControlInput"
      />
    </label>

    <!-- select ------------------------------------------------------------- -->
    <label v-else-if="widget.type === 'select'" class="wdg__field">
      <span v-if="widget.label" class="wdg__label">{{ widget.label }}</span>
      <select class="wdg__select" :value="liveValue" @change="onControlInput">
        <option value="" disabled>Select…</option>
        <option v-for="(opt, i) in selectOptions" :key="i" :value="opt">{{ opt }}</option>
      </select>
    </label>

    <!-- checkbox ----------------------------------------------------------- -->
    <label v-else-if="widget.type === 'checkbox'" class="wdg__field wdg__field--checkbox">
      <input
        class="wdg__checkbox"
        type="checkbox"
        :checked="isChecked"
        @change="onToggleCheckbox"
      />
      <span v-if="widget.label" class="wdg__label">{{ widget.label }}</span>
    </label>

    <!-- button ------------------------------------------------------------- -->
    <div v-else-if="widget.type === 'button'" class="wdg__button-wrap">
      <div class="wdg__button-row">
        <button
          class="wdg__button"
          :disabled="running || !widget.script"
          :title="widget.script ? '' : 'Pick a script in Edit mode → Settings'"
          @click="runButton"
        >
          {{ running ? '…' : (widget.label || 'Run') }}
        </button>
      </div>
      <div v-if="status" class="wdg__status">{{ status }}</div>
    </div>
  </div>
</template>
