import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  root: 'web',
  plugins: [react()],
  build: { outDir: '../dist/web', emptyOutDir: true, chunkSizeWarningLimit: 900 },
  server: {
    port: 5173,
    // During UI work, the API and files come from `pnpm studio`.
    proxy: { '/api': 'http://127.0.0.1:3200', '/artifacts': 'http://127.0.0.1:3200' },
  },
});
