<script setup>
/**
 * WidgetPanel.vue — settings side panel for the selected dashboard widget
 * (visual builder). Every field change commits through
 * store.updateDashboardWidget, so each edit is one undo step. Layout
 * numbers are clamped to the 12-column grid.
 */
import { computed } from 'vue';
import { useSpreadsheet } from '../../composables/useSpreadsheet.js';
import { DASH_COLS, DASH_MIN_W, DASH_MIN_H, INPUT_TYPES, collectControls } from '../../core/dashboard.js';

const props = defineProps({
  widget: { type: Object, required: true },
  sheetId: { type: String, required: true },
});
const emit = defineEmits(['close', 'delete']);

const store = useSpreadsheet();
const w = computed(() => props.widget);
const sheetNames = computed(() => store.sheetNames.value);
// Scripts are stored on the widget by ID (stable across renames).
const scriptList = computed(() => store.library.value.scripts ?? []);
// collectControls returns a { controlName: value } map — names are the keys.
const controlNames = computed(() =>
  Object.keys(collectControls(store.dashboardSheet.value)),
);

const CHART_TYPES = ['bar', 'line', 'pie', 'doughnut'];

function commit(patch) {
  store.updateDashboardWidget(props.sheetId, props.widget.id, patch);
}

function commitText(key, e) {
  commit({ [key]: e.target.value });
}

function commitBinding(key, e) {
  commit({ binding: { ...props.widget.binding, [key]: e.target.value } });
}

function commitOptions(e) {
  const options = e.target.value.split('\n').map((s) => s.trim()).filter(Boolean);
  commit({ options });
}

function onNum(key, e, min, max) {
  const n = parseInt(e.target.value, 10);
  if (!Number.isFinite(n)) return;
  commit({ [key]: Math.min(Math.max(min, n), max) });
}
</script>

<template>
  <aside class="wp">
    <header class="wp__head">
      <span class="wp__type">{{ w.type }}</span>
      <code class="wp__id">{{ w.id }}</code>
      <button class="wp__close" title="Close panel" @click="emit('close')">✕</button>
    </header>

    <!-- layout (all types) -->
    <section class="wp__section">
      <h4>Layout</h4>
      <div class="wp__grid">
        <label>X
          <input type="number" :value="w.x" min="0" :max="DASH_COLS - w.w"
                 @change="onNum('x', $event, 0, DASH_COLS - w.w)" />
        </label>
        <label>Y
          <input type="number" :value="w.y" min="0" @change="onNum('y', $event, 0, 40)" />
        </label>
        <label>W
          <input type="number" :value="w.w" :min="DASH_MIN_W" :max="DASH_COLS - w.x"
                 @change="onNum('w', $event, DASH_MIN_W, DASH_COLS - w.x)" />
        </label>
        <label>H
          <input type="number" :value="w.h" :min="DASH_MIN_H"
                 @change="onNum('h', $event, DASH_MIN_H, 40)" />
        </label>
      </div>
    </section>

    <!-- text -->
    <section v-if="w.type === 'text'" class="wp__section">
      <h4>Content</h4>
      <textarea class="wp__textarea" rows="6" :value="w.text"
                spellcheck="false" @change="commitText('text', $event)" />
    </section>

    <!-- table / chart -->
    <section v-else-if="w.type === 'table' || w.type === 'chart'" class="wp__section">
      <h4>Data</h4>
      <label class="wp__field">Title
        <input type="text" :value="w.title" @change="commitText('title', $event)" />
      </label>
      <label class="wp__field">Sheet
        <select :value="w.binding.sheet" @change="commitBinding('sheet', $event)">
          <option value="">— pick a sheet —</option>
          <option v-for="n in sheetNames" :key="n" :value="n">{{ n }}</option>
        </select>
      </label>
      <label class="wp__field">Range (e.g. A1:C10)
        <input type="text" :value="w.binding.range" spellcheck="false"
               @change="commitBinding('range', $event)" />
      </label>
      <template v-if="w.type === 'chart'">
        <label class="wp__field">Chart type
          <select :value="w.chartType" @change="commitText('chartType', $event)">
            <option v-for="t in CHART_TYPES" :key="t" :value="t">{{ t }}</option>
          </select>
        </label>
        <label class="wp__field">Fallback control
          <select :value="w.control" @change="commitText('control', $event)">
            <option value="">— none —</option>
            <option v-for="c in controlNames" :key="c" :value="c">{{ c }}</option>
          </select>
        </label>
      </template>
    </section>

    <!-- input -->
    <section v-else-if="w.type === 'input'" class="wp__section">
      <h4>Control</h4>
      <label class="wp__field">Label
        <input type="text" :value="w.label" @change="commitText('label', $event)" />
      </label>
      <label class="wp__field">Control name
        <input type="text" :value="w.control" spellcheck="false"
               @change="commitText('control', $event)" />
      </label>
      <label class="wp__field">Placeholder
        <input type="text" :value="w.placeholder" @change="commitText('placeholder', $event)" />
      </label>
      <label class="wp__field">Input type
        <select :value="w.inputType || 'text'" @change="commitText('inputType', $event)">
          <option v-for="t in INPUT_TYPES" :key="t" :value="t">{{ t }}</option>
        </select>
      </label>
      <h4>Cell binding</h4>
      <label class="wp__field">Sheet
        <select :value="w.binding?.sheet" @change="commitBinding('sheet', $event)">
          <option value="">— not bound —</option>
          <option v-for="n in sheetNames" :key="n" :value="n">{{ n }}</option>
        </select>
      </label>
      <label class="wp__field">Cell (e.g. B2)
        <input type="text" :value="w.binding?.range" spellcheck="false"
               @change="commitBinding('range', $event)" />
      </label>
      <p class="wp__hint">When bound, the input shows the cell's live value and
        edits write straight back to it — both directions.</p>
    </section>

    <!-- select -->
    <section v-else-if="w.type === 'select'" class="wp__section">
      <h4>Control</h4>
      <label class="wp__field">Label
        <input type="text" :value="w.label" @change="commitText('label', $event)" />
      </label>
      <label class="wp__field">Control name
        <input type="text" :value="w.control" spellcheck="false"
               @change="commitText('control', $event)" />
      </label>
      <label class="wp__field">Options (one per line)
        <textarea class="wp__textarea" rows="4" :value="w.options.join('\n')"
                  spellcheck="false" @change="commitOptions($event)" />
      </label>
      <h4>Cell binding</h4>
      <label class="wp__field">Sheet
        <select :value="w.binding?.sheet" @change="commitBinding('sheet', $event)">
          <option value="">— not bound —</option>
          <option v-for="n in sheetNames" :key="n" :value="n">{{ n }}</option>
        </select>
      </label>
      <label class="wp__field">Cell (e.g. B2)
        <input type="text" :value="w.binding?.range" spellcheck="false"
               @change="commitBinding('range', $event)" />
      </label>
      <p class="wp__hint">When bound, the select shows the cell's live value and
        edits write straight back to it — both directions.</p>
    </section>

    <!-- checkbox -->
    <section v-else-if="w.type === 'checkbox'" class="wp__section">
      <h4>Control</h4>
      <label class="wp__field">Label
        <input type="text" :value="w.label" @change="commitText('label', $event)" />
      </label>
      <label class="wp__field">Control name
        <input type="text" :value="w.control" spellcheck="false"
               @change="commitText('control', $event)" />
      </label>
      <label class="wp__field">Checked value
        <input type="text" :value="w.checkedValue" spellcheck="false"
               @change="commitText('checkedValue', $event)" />
      </label>
      <label class="wp__field">Unchecked value
        <input type="text" :value="w.uncheckedValue" spellcheck="false"
               @change="commitText('uncheckedValue', $event)" />
      </label>
      <h4>Cell binding</h4>
      <label class="wp__field">Sheet
        <select :value="w.binding?.sheet" @change="commitBinding('sheet', $event)">
          <option value="">— not bound —</option>
          <option v-for="n in sheetNames" :key="n" :value="n">{{ n }}</option>
        </select>
      </label>
      <label class="wp__field">Cell (e.g. B2)
        <input type="text" :value="w.binding?.range" spellcheck="false"
               @change="commitBinding('range', $event)" />
      </label>
      <p class="wp__hint">The box is checked when the bound cell equals the
        checked value; toggling writes the checked/unchecked value back —
        both directions. Defaults: “true” / “false”.</p>
    </section>

    <!-- button -->
    <section v-else-if="w.type === 'button'" class="wp__section">
      <h4>Button</h4>
      <label class="wp__field">Label
        <input type="text" :value="w.label" @change="commitText('label', $event)" />
      </label>
      <label class="wp__field">Script
        <select :value="w.script" @change="commitText('script', $event)">
          <option value="">— pick a script —</option>
          <option v-for="s in scriptList" :key="s.id" :value="s.id">{{ s.name }}</option>
        </select>
      </label>
      <label class="wp__field">Target sheet
        <select :value="w.targetSheet" @change="commitText('targetSheet', $event)">
          <option value="">— none —</option>
          <option v-for="n in sheetNames" :key="n" :value="n">{{ n }}</option>
        </select>
      </label>
    </section>

    <footer class="wp__foot">
      <button class="wp__delete" @click="emit('delete')">Delete widget</button>
    </footer>
  </aside>
</template>
