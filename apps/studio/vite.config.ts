import react from '@vitejs/plugin-react';
import { defaultClientConditions, defineConfig } from 'vite';

export default defineConfig({
  root: 'web',
  plugins: [react()],
  // Workspace packages, such as the 3D realism shared with the walkthrough, come from their source as
  // in tests: a package's built copy goes stale, and the page then runs code that is no longer there.
  resolve: { conditions: ['workspace-source', ...defaultClientConditions] },
  build: { outDir: '../dist/web', emptyOutDir: true, chunkSizeWarningLimit: 900,
    // A small model stays a file: the page's security rules refuse to read one written into the script.
    assetsInlineLimit: (file) => (file.endsWith('.glb') ? false : undefined),
  },
  server: {
    port: 5173,
    // During UI work, the API and files come from `pnpm studio`.
    proxy: { '/api': 'http://127.0.0.1:3200', '/artifacts': 'http://127.0.0.1:3200' },
  },
});
