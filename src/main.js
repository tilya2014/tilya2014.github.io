/**
 * main.js — application entry point.
 *
 * Keeps bootstrapping separate from the root component so main.js stays
 * a one-liner and App stays testable in isolation. The single global
 * stylesheet is imported here so Vite bundles it with the app.
 */
import { createApp } from 'vue';
import './styles/main.css';
import App from './App.vue';

createApp(App).mount('#app');
