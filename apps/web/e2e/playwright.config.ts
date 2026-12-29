import { defineConfig, devices } from '@playwright/test'
import { applyHostRules } from './host-rules'

// E2E_HOST_RESOLVER_RULES maps a test host name, e.g. "MAP candidate.vietstar.test 127.0.0.1" for
// the candidate stack, in the browser and in the test process (API requests); no host settings change.
const hostRules = process.env.E2E_HOST_RESOLVER_RULES
applyHostRules(hostRules)
const browserUse = {
  ...devices['Desktop Chrome'],
  channel: process.env.E2E_BROWSER_CHANNEL || undefined,
  launchOptions: { args: hostRules ? [`--host-resolver-rules=${hostRules}`] : [] },
}

// Runs against an already running stack: the BFF (Keycloak sign-in, /api/auth)
// in front of the API and this application's server, plus Mailpit for the
// Keycloak action emails. Nothing is started here. For the public website
// alone, playwright.public.config.ts starts a self-contained stack.
export default defineConfig({
  testDir: '.',
  testMatch: '**/*.spec.ts',
  // They have configurations of their own (playwright.visual.config.ts, playwright.measure.config.ts).
  testIgnore: ['visual/**', 'measure/**'],
  outputDir: './test-results',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: process.env.CI ? [['list'], ['html', { outputFolder: './playwright-report', open: 'never' }]] : 'list',
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:4000',
    // The candidate stack (vietstar-docs:candidate-stack) serves a certificate
    // from its own internal CA; set E2E_IGNORE_HTTPS_ERRORS=1 there only.
    ignoreHTTPSErrors: process.env.E2E_IGNORE_HTTPS_ERRORS === '1',
    locale: 'vi-VN',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  // E2E_BROWSER_CHANNEL (e.g. msedge or chrome) uses an installed browser
  // instead of Playwright's bundled Chromium.
  //
  // `setup` signs the administrator in once (on Keycloak) and stores the
  // session, so the specs do not sign in from every worker. `website` runs the
  // public-website checks before any spec that publishes products or edits the
  // contact details, so what they see does not change underneath them.
  projects: [
    { name: 'setup', testMatch: /auth\.setup\.ts$/, use: browserUse },
    { name: 'website', grep: /@website/, use: browserUse },
    { name: 'chromium', grepInvert: /@website/, dependencies: ['setup', 'website'], use: browserUse },
  ],
})
