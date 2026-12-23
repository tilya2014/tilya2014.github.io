/**
 * components/ScriptEditor.js
 *
 * A code editor with syntax highlighting, built without dependencies.
 *
 * Technique: a <pre> with highlighted HTML sits BEHIND a transparent
 * <textarea>. The textarea is what you type into; the <pre> is what you
 * see. Both share identical font metrics, padding and wrapping, and the
 * <pre> is scrolled in lockstep with the textarea, so the caret and the
 * colours always line up.
 *
 * Props/events follow the v-model convention so it drops into any form.
 */
import { ref, computed, onMounted, nextTick } from 'vue';
import { highlightJavaScript } from '../core/highlight.js';

export default {
  name: 'ScriptEditor',

  props: {
    modelValue: { type: String, default: '' },
    disabled: { type: Boolean, default: false },
    placeholder: { type: String, default: '' },
  },

  emits: ['update:modelValue'],

  // NOTE: other listeners (e.g. @keydown from the parent) fall through to
  // the root element automatically, so the panel can own all shortcuts.
  inheritAttrs: true,

  setup(props, { emit }) {
    const textarea = ref(null);
    const highlight = ref(null);

    const highlightedHtml = computed(() => {
      // Trailing newline keeps the last empty line visible in the <pre>.
      const src = props.modelValue.endsWith('\n')
        ? props.modelValue + ' '
        : props.modelValue;
      return highlightJavaScript(src);
    });

    function onInput(event) {
      emit('update:modelValue', event.target.value);
    }

    // Keep the highlight layer scrolled exactly with the textarea.
    function syncScroll() {
      if (highlight.value && textarea.value) {
        highlight.value.scrollTop = textarea.value.scrollTop;
        highlight.value.scrollLeft = textarea.value.scrollLeft;
      }
    }

    // Align both layers on first paint (e.g. when the panel is resized).
    onMounted(() => nextTick(syncScroll));

    return {
      textarea,
      highlight,
      highlightedHtml,
      onInput,
      syncScroll,
    };
  },

  template: `
    <div class="code-editor" :class="{ 'code-editor--disabled': disabled }">
      <pre
        ref="highlight"
        class="code-editor__highlight"
        aria-hidden="true"
        v-html="highlightedHtml"
      ></pre>
      <textarea
        ref="textarea"
        class="code-editor__input"
        :value="modelValue"
        :disabled="disabled"
        :placeholder="placeholder"
        spellcheck="false"
        autocapitalize="off"
        autocomplete="off"
        wrap="soft"
        aria-label="Script source"
        @input="onInput"
        @scroll="syncScroll"
      ></textarea>
    </div>
  `,
};
