import { defineConfig, devices } from '@playwright/test'

const browserUse = { ...devices['Desktop Chrome'], channel: process.env.E2E_BROWSER_CHANNEL || undefined }

// Runs against an already running stack (Vite or Caddy in front of the API,
// plus Mailpit). Nothing is started here.
export default defineConfig({
  testDir: '.',
  testMatch: '**/*.spec.ts',
  outputDir: './test-results',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  // Hosted runners have 4 vCPUs shared with the server, Vite, PostgreSQL,
  // Garage and Mailpit: two browser workers keep the machine responsive.
  workers: process.env.CI ? 2 : undefined,
  reporter: process.env.CI ? [['list'], ['html', { outputFolder: './playwright-report', open: 'never' }]] : 'list',
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:5173',
    locale: 'vi-VN',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  // E2E_BROWSER_CHANNEL (e.g. msedge or chrome) uses an installed browser
  // instead of Playwright's bundled Chromium.
  //
  // `setup` signs the administrator in once and stores the session, so the
  // specs do not trip the login throttle by signing in from every worker.
  // `website` runs the public-website design checks before any spec that
  // publishes products or edits the contact details, so what they see does
  // not change underneath them.
  projects: [
    { name: 'setup', testMatch: /auth\.setup\.ts$/, use: browserUse },
    { name: 'website', grep: /@website/, use: browserUse },
    { name: 'chromium', grepInvert: /@website/, dependencies: ['setup', 'website'], use: browserUse },
  ],
})
