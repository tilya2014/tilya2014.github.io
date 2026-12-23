/**
 * App.js — root component.
 *
 * Pure composition: no state, no logic. All application state lives in the
 * useSpreadsheet() store; components are dumb views over it. This keeps the
 * root trivially testable and the layout declarative.
 */
import Toolbar from './components/Toolbar.js';
import SheetGrid from './components/SheetGrid.js';
import StatusBar from './components/StatusBar.js';
import ScriptPanel from './components/ScriptPanel.js';
import { useSpreadsheet } from './composables/useSpreadsheet.js';

export default {
  name: 'App',
  components: { Toolbar, SheetGrid, StatusBar, ScriptPanel },
  setup() {
    // Only layout state lives here; everything else is in the store.
    const { scriptPanelOpen } = useSpreadsheet();
    return { scriptPanelOpen };
  },
  template: `
    <div class="app">
      <Toolbar />
      <main class="app__main">
        <SheetGrid />
        <ScriptPanel v-if="scriptPanelOpen" />
      </main>
      <StatusBar />
    </div>
  `,
};
