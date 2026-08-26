import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end coverage of the order lifecycle against a real API and a real
 * database. This is deliberately thin: the invariants are proven by the Vitest
 * suite, and what E2E adds is proof that the wiring between the browser, the API
 * and the database actually holds together.
 *
 * Run against a seeded database:
 *   pnpm db:migrate && pnpm db:seed && pnpm db:seed:demo
 *   pnpm e2e
 */
export default defineConfig({
  testDir: './e2e',
  fullyParallel: false, // one database, shared state
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [['html', { open: 'never' }], ['list']] : 'list',

  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:5173',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },

  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],

  // Starts the API and the web app unless something is already listening.
  webServer: {
    command: 'pnpm --dir ../.. dev',
    url: 'http://localhost:5173',
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
