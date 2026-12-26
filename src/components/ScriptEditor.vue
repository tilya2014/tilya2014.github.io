<script setup>
/**
 * ScriptEditor.vue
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
 *
 * Autocomplete: a popup lists candidates from core/completions.js,
 * anchored at the caret via a hidden mirror <div> (same font metrics
 * as the textarea). Appears after typing ≥MIN_TRIGGER_CHARS or on
 * Ctrl+Space; ↑/↓ select, Enter/Tab accept, Esc dismisses. Accepting
 * goes through replaceSelection(), so Ctrl+Z still works.
 *
 * NOTE: other listeners (e.g. @keydown from the parent) fall through to
 * the root element automatically, so the panel can own all shortcuts.
 * The editor itself handles Tab / Shift+Tab (see onKeydown below) — those
 * never bubble anywhere because plain Tab is preventDefault-ed here.
 */
import { ref, computed, watch, onMounted, onBeforeUnmount, nextTick } from 'vue';
import { highlightJavaScript } from '../core/highlight.js';
import { completionsFor, tokenBefore } from '../core/completions.js';

const props = defineProps({
  modelValue: { type: String, default: '' },
  disabled: { type: Boolean, default: false },
  placeholder: { type: String, default: '' },
});

const emit = defineEmits(['update:modelValue']);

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
  // Let v-model land before measuring the token at the caret.
  nextTick(() => updateCompletions());
}

// --- Tab = indent, Shift+Tab = outdent ----------------------------

// Match the formatter's convention (formatCode.js): a source that
// already uses tabs keeps them, otherwise two spaces.
function indentUnit() {
  return props.modelValue.includes('\t') ? '\t' : '  ';
}

// Replace the current selection with `text` while keeping the browser's
// native undo stack intact. execCommand fires an `input` event (which
// drives v-model); the setRangeText fallback has to emit manually.
function replaceSelection(el, text) {
  el.focus();
  if (typeof document.execCommand === 'function'
    && document.execCommand('insertText', false, text)) {
    return;
  }
  el.setRangeText(text, el.selectionStart, el.selectionEnd, 'end');
  emit('update:modelValue', el.value);
  nextTick(syncScroll);
}

function indentSelection(el) {
  const unit = indentUnit();
  const value = el.value;
  const start = el.selectionStart;
  const end = el.selectionEnd;
  const selected = value.slice(start, end);

  // No multi-line selection: plain indent insert at the caret.
  if (!selected.includes('\n')) {
    replaceSelection(el, unit);
    return;
  }

  // Indent every non-blank line of the selection; blank lines are left
  // alone so trailing whitespace doesn't accumulate.
  const indented = selected
    .split('\n')
    .map((line) => (line.trim() === '' ? line : unit + line))
    .join('\n');
  replaceSelection(el, indented);
  el.setSelectionRange(start, start + indented.length);
}

function dedentSelection(el) {
  const unit = indentUnit();
  const value = el.value;
  const start = el.selectionStart;
  const end = el.selectionEnd;

  // Widen the region to whole lines so partial selections behave.
  const lineStart = value.lastIndexOf('\n', start - 1) + 1;
  let lineEnd = value.indexOf('\n', end);
  if (lineEnd === -1) lineEnd = value.length;

  const block = value.slice(lineStart, lineEnd);
  const width = unit.length;
  const dedented = block
    .split('\n')
    .map((line) => {
      let i = 0;
      while (i < width && (line[i] === ' ' || line[i] === '\t')) i++;
      return line.slice(i);
    })
    .join('\n');

  if (dedented === block) return; // nothing to remove

  el.setSelectionRange(lineStart, lineEnd);
  replaceSelection(el, dedented);
  // Keep the caret at its original column as closely as possible.
  const caret = Math.max(lineStart, start - (block.length - dedented.length));
  el.setSelectionRange(caret, caret);
}

function onKeydown(event) {
  const el = textarea.value;
  if (!el || props.disabled) return;

  // Ctrl+Space: force the popup open at the caret.
  if (event.ctrlKey && !event.altKey && !event.metaKey && event.code === 'Space') {
    event.preventDefault();
    updateCompletions({ force: true });
    return;
  }

  // While the popup is open it owns the navigation/accept keys.
  if (onCompletionKeydown(event)) return;

  if (event.key !== 'Tab') {
    // Any other key (arrows, clicks elsewhere) closes a stale popup;
    // plain typing refreshes it via onInput.
    if (completions.value && !['Backspace', 'Delete'].includes(event.key)) {
      closeCompletions();
    }
    return;
  }
  if (event.ctrlKey || event.altKey || event.metaKey) return; // let combos pass through
  event.preventDefault(); // never move focus out of the editor
  if (event.shiftKey) dedentSelection(el);
  else indentSelection(el);
}

// Keep the highlight layer scrolled exactly with the textarea.
function syncScroll() {
  if (highlight.value && textarea.value) {
    highlight.value.scrollTop = textarea.value.scrollTop;
    highlight.value.scrollLeft = textarea.value.scrollLeft;
  }
  // The popup is anchored to a caret position; hide it when the view
  // scrolls under it (cheap + predictable).
  closeCompletions();
}

// --- Autocomplete ----------------------------------------------------

const completions = ref(null); // { items, index, start, left, top }
const mirror = ref(null);
const list = ref(null);

function closeCompletions() {
  completions.value = null;
}

/**
 * Caret position in editor coordinates using a hidden mirror div:
 * same computed styles + width as the textarea, containing the text
 * up to the caret plus a zero-width marker span we can measure.
 */
function caretPosition(el, caret) {
  const m = mirror.value;
  const ta = el ?? textarea.value;
  if (!m || !ta) return null;
  const cs = getComputedStyle(ta);
  for (const prop of [
    'boxSizing', 'width', 'paddingTop', 'paddingRight', 'paddingBottom',
    'paddingLeft', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth',
    'borderLeftWidth', 'fontFamily', 'fontSize', 'fontWeight',
    'fontStyle', 'fontVariant', 'lineHeight', 'letterSpacing',
    'wordSpacing', 'tabSize', 'whiteSpace', 'overflowWrap',
  ]) {
    m.style[prop] = cs[prop];
  }
  m.textContent = ta.value.slice(0, caret);
  const marker = document.createElement('span');
  marker.textContent = '\u200b'; // zero-width space
  m.appendChild(marker);
  const left = marker.offsetLeft - ta.scrollLeft;
  const top = marker.offsetTop + marker.offsetHeight - ta.scrollTop;
  return { left, top };
}

/** Open (or refresh) the popup for the token before the caret. */
function updateCompletions({ force = false } = {}) {
  const el = textarea.value;
  if (!el || props.disabled) return;
  const caret = el.selectionStart;
  if (caret !== el.selectionEnd) return closeCompletions(); // selection ≠ token

  const { start } = tokenBefore(el.value, caret);
  const items = completionsFor(el.value, caret, { force });
  if (items.length === 0) return closeCompletions();

  const pos = caretPosition(el, caret) ?? { left: 0, top: 0 };
  // Keep the popup inside the editor box horizontally.
  const left = Math.max(4, Math.min(pos.left, el.clientWidth - 200));
  completions.value = { items, index: 0, start, left, top: pos.top };
  nextTick(scrollActiveIntoView);
}

function acceptCompletion(item = completions.value?.items[completions.value.index]) {
  const state = completions.value;
  if (!item || !state) return;
  const el = textarea.value;
  closeCompletions();
  if (!el) return;
  el.focus();
  // Replace just the typed token with the full candidate.
  el.setSelectionRange(state.start, el.selectionStart);
  replaceSelection(el, item.insertText);
}

function scrollActiveIntoView() {
  const state = completions.value;
  if (!state || !list.value) return;
  const row = list.value.children[state.index];
  row?.scrollIntoView({ block: 'nearest' });
}

function onCompletionKeydown(event) {
  const state = completions.value;
  if (!state) return false;
  switch (event.key) {
    case 'ArrowDown':
      state.index = (state.index + 1) % state.items.length;
      break;
    case 'ArrowUp':
      state.index = (state.index - 1 + state.items.length) % state.items.length;
      break;
    case 'Enter':
    case 'Tab':
      acceptCompletion();
      break;
    case 'Escape':
      closeCompletions();
      break;
    default:
      return false; // typing continues: input handler refreshes the list
  }
  event.preventDefault();
  event.stopPropagation(); // keep the panel from seeing handled keys
  nextTick(scrollActiveIntoView);
  return true;
}

// Reposition the popup on resize of the editor (panel resize handles
// it via CSS; observe the textarea to stay anchored).
let resizeObserver = null;

// Close on blur (clicking elsewhere in the app) — but NOT when the
// popup itself is clicked (mousedown is preventDefault-ed instead).
function onGlobalPointerDown(event) {
  if (completions.value && !event.target.closest('.code-editor__completions')) {
    closeCompletions();
  }
}

// Any model change from OUTSIDE (tab switch, format, run) invalidates
// stored caret offsets.
watch(() => props.modelValue, () => {
  if (completions.value) closeCompletions();
});

onMounted(() => {
  document.addEventListener('pointerdown', onGlobalPointerDown, true);
  resizeObserver = new ResizeObserver(() => {
    if (completions.value) updateCompletions();
  });
  if (textarea.value) resizeObserver.observe(textarea.value);
});

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onGlobalPointerDown, true);
  resizeObserver?.disconnect();
});

// Align both layers on first paint (e.g. when the panel is resized).
onMounted(() => nextTick(syncScroll));
</script>

<template>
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
      @keydown="onKeydown"
      @scroll="syncScroll"
    ></textarea>

    <!-- Caret measurement mirror (same box as the textarea). -->
    <div ref="mirror" class="code-editor__mirror" aria-hidden="true"></div>

    <ul
      v-if="completions"
      ref="list"
      class="code-editor__completions"
      role="listbox"
      aria-label="Completions"
      :style="{ left: completions.left + 'px', top: (completions.top + 2) + 'px' }"
    >
      <li
        v-for="(item, i) in completions.items"
        :key="item.label"
        role="option"
        :aria-selected="i === completions.index"
        class="code-editor__completion"
        :class="{ 'code-editor__completion--active': i === completions.index }"
        :title="item.detail"
        @mousedown.prevent="acceptCompletion(item)"
        @mouseenter="completions.index = i"
      >
        <span class="code-editor__completion-label">{{ item.label }}</span>
        <span class="code-editor__completion-kind" :data-kind="item.kind">{{ item.kind }}</span>
      </li>
    </ul>
  </div>
</template>
