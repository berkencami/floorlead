import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';

// Workspace packages are devDependencies, so electron-vite bundles them instead of
// leaving a runtime import of their TypeScript sources.
export default defineConfig({
  main: {},
  preload: {},
  renderer: {
    plugins: [react()],
  },
});
