import { defineConfig } from 'vitest/config';

// Separate from vite.config.ts: the Cesium plugin isn't needed (or wanted) for unit tests.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
