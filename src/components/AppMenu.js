/**
 * components/AppMenu.js
 *
 * A small dropdown menu used by the toolbar (File / Edit / Insert / Format).
 * Presentation-only: it knows nothing about the spreadsheet store. Parent
 * components pass the menu definition and receive a `select` event with the
 * item id, keeping all behaviour in the store layer.
 *
 * No build step: plain JS module + runtime template string.
 */

export default {
  name: 'AppMenu',

  props: {
    /** Menu title shown on the trigger button, e.g. "Edit". */
    label: { type: String, required: true },
    /**
     * Array of items: { id, title, disabled?, divider?, hint? }
     * `id` is emitted on `select`.
     */
    items: { type: Array, required: true },
  },

  emits: ['select'],

  setup(props, { emit }) {
    let root = null;

    function open(event) {
      root = event.currentTarget.closest('.app-menu');
      root.classList.add('is-open');
      // Close on any outside click (capture so menu clicks don't close it first).
      document.addEventListener('click', onOutsideClick, true);
    }

    function close() {
      root?.classList.remove('is-open');
      document.removeEventListener('click', onOutsideClick, true);
    }

    function onOutsideClick(event) {
      if (root && !root.contains(event.target)) close();
    }

    function choose(item) {
      close();
      if (!item.disabled) emit('select', item.id);
    }

    return { open, choose };
  },

  template: `
    <div class="app-menu">
      <button type="button" class="app-menu__trigger" @click="open">{{ label }}</button>
      <ul class="app-menu__list">
        <template v-for="item in items" :key="item.id ?? item.title">
          <li v-if="item.divider" class="app-menu__divider" aria-hidden="true"></li>
          <li v-else>
            <button
              type="button"
              class="app-menu__item"
              :class="{ 'is-disabled': item.disabled }"
              :disabled="item.disabled"
              @click="choose(item)"
            >
              <span>{{ item.title }}</span>
              <span v-if="item.hint" class="app-menu__hint">{{ item.hint }}</span>
            </button>
          </li>
        </template>
      </ul>
    </div>
  `,
};
