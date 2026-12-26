import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

export default defineConfig({
  // Relative base so the built app works on GitHub Pages project pages
  // (https://<user>.github.io/<repo>/) and from the filesystem alike.
  base: './',
  plugins: [vue()],
});
