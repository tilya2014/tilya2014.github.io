<script setup>
/**
 * App.vue — root component.
 *
 * Pure composition: no state, no logic. All application state lives in the
 * useSpreadsheet() store; components are dumb views over it. This keeps the
 * root trivially testable and the layout declarative.
 */
import Toolbar from './components/Toolbar.vue';
import SheetGrid from './components/SheetGrid.vue';
import SheetTabs from './components/SheetTabs.vue';
import StatusBar from './components/StatusBar.vue';
import ScriptPanel from './components/ScriptPanel.vue';
import DashboardSurface from './components/dashboard/DashboardSurface.vue';
import { useSpreadsheet } from './composables/useSpreadsheet.js';

// Only layout state lives here; everything else is in the store.
const { scriptPanelOpen, dashboardSheet } = useSpreadsheet();
</script>

<template>
  <div class="app">
    <Toolbar />

    <main class="app__main">
      <!-- Dashboards render on their own surface; grid sheets get the grid. -->
      <DashboardSurface v-if="dashboardSheet" />
      <SheetGrid v-else />
      <ScriptPanel v-if="scriptPanelOpen" />
    </main>

    <SheetTabs />
    <StatusBar />
  </div>
</template>
