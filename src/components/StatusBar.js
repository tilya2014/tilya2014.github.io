/**
 * components/StatusBar.js
 *
 * Read-only footer: current selection range, a scope hint (values only —
 * no formulas), and the autosave indicator backed by the store's savedAt.
 */
import { computed } from 'vue';
import { useSpreadsheet } from '../composables/useSpreadsheet.js';

export default {
  name: 'StatusBar',
  setup() {
    const { selectionLabel, savedAt, fileName } = useSpreadsheet();

    const saveStatus = computed(() =>
      savedAt.value
        ? `Autosaved ${new Date(savedAt.value).toLocaleTimeString()}`
        : 'Not saved yet',
    );

    return { selectionLabel, saveStatus };
  },
  template: `
    <footer class="statusbar">
      <span class="statusbar__range">{{ selectionLabel }}</span>
      <span class="statusbar__file" :title="'Export as ' + fileName">{{ fileName }}</span>
      <span class="statusbar__hint">Values only — no formulas</span>
      <span class="statusbar__save">{{ saveStatus }}</span>
    </footer>
  `,
};
