import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Every worker shares one physical database (inventory_test), so the suite
    // must run in a single fork. This limits Vitest workers, NOT concurrent
    // queries inside a test — concurrency tests still use Promise.all.
    pool: 'forks',
    poolOptions: { forks: { singleFork: true } },
    globalSetup: ['./test/global-setup.ts'],
    setupFiles: ['./test/setup.ts'],
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
