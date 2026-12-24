import { defineConfig, devices } from '@playwright/test'

const port = Number(process.env.E2E_PUBLIC_PORT ?? '4280')

// The public website specs (tagged @website) against the built server-rendered
// website and a stub catalog, started here: no API, BFF or Keycloak needed.
//   bun run build && bun run test:e2e:public
export default defineConfig({
  testDir: '.',
  testMatch: '**/*.spec.ts',
  // They have configurations of their own (playwright.visual.config.ts, playwright.measure.config.ts).
  testIgnore: ['visual/**', 'measure/**'],
  grep: /@website/,
  outputDir: './test-results',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  forbidOnly: !!process.env.CI,
  workers: 1,
  reporter: 'list',
  use: {
    ...devices['Desktop Chrome'],
    channel: process.env.E2E_BROWSER_CHANNEL || undefined,
    baseURL: `http://127.0.0.1:${String(port)}`,
    locale: 'vi-VN',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'node scripts/e2e-public-stack.ts',
    cwd: '..',
    url: `http://127.0.0.1:${String(port)}/`,
    reuseExistingServer: false,
    timeout: 60_000,
    stdout: 'pipe',
  },
})
