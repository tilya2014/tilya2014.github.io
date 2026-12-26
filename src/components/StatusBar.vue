<script setup>
/**
 * StatusBar.vue
 *
 * Read-only footer: current selection range, the open workbook file name
 * (with a dirty marker), the active sheet name, and the autosave indicator
 * backed by the store's savedAt.
 */
import { computed } from 'vue';
import { useSpreadsheet } from '../composables/useSpreadsheet.js';

const { selectionLabel, savedAt, activeSheetName, fileName, dirty } = useSpreadsheet();

const workbookLabel = computed(() =>
  (fileName.value ?? 'Untitled') + (dirty.value ? ' •' : ''),
);

const saveStatus = computed(() =>
  savedAt.value
    ? `Autosaved ${new Date(savedAt.value).toLocaleTimeString()}`
    : 'Not saved yet',
);
</script>

<template>
  <footer class="statusbar">
    <span class="statusbar__range">{{ selectionLabel }}</span>
    <span class="statusbar__workbook" :title="'Workbook: ' + (fileName ?? 'unsaved')">{{ workbookLabel }}</span>
    <span class="statusbar__file" :title="'Sheet: ' + activeSheetName">{{ activeSheetName }}</span>
    <span class="statusbar__save">{{ saveStatus }}</span>
  </footer>
</template>
