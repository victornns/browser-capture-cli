import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    setupFiles: ['test/setup.ts'],
    // Integration tests launch real Chromium instances.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
