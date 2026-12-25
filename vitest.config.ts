import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    // Workspace packages resolve to their TypeScript source, so tests never need a prior build.
    conditions: ['workspace-source'],
  },
  ssr: {
    resolve: {
      conditions: ['workspace-source'],
    },
  },
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts', 'scripts/**/*.test.ts'],
    // Starting a database in a setup hook can be slow when every test file runs at once.
    hookTimeout: 60000,
    // Building 3D models and PDFs is heavy, and every test file runs at once; 5 s is too tight on a busy machine.
    testTimeout: 30000,
  },
});
