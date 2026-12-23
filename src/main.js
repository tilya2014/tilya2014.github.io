/**
 * main.js — application entry point.
 *
 * Keeps bootstrapping separate from the root component so main.js stays
 * a one-liner and App stays testable in isolation.
 */
import { createApp } from 'vue';
import App from './App.js';

createApp(App).mount('#app');
