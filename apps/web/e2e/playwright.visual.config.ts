import { join } from 'node:path'
import { defineConfig } from '@playwright/test'

// The layout checks of the reference gallery (vietstar-docs:screen-patterns, "Layout checks") and of the tables of the
// built staff application: static files with synthetic data, so nothing else runs.
// `bun run build && bun run gallery:build && bun run test:visual`, in CI in the web job.
// Only `task test:visual` leaves the pictures out, on a Linux distribution without a Playwright profile and without a
// container runtime (vietstar-docs:container-runtime, "Layout checks"). CI always compares them.
if (process.env.CI && process.env.VISUAL_PICTURES === 'skip') throw new Error('VISUAL_PICTURES=skip is not for CI.')

export default defineConfig({
  testDir: './visual',
  // Pictures are approved by a person: a missing or different one always fails (--update-snapshots says otherwise).
  updateSnapshots: 'none',
  // Approved pictures come from the Linux browser CI uses. Another system draws letters differently, so it compares only
  // with pictures of its own, which stay on that machine.
  snapshotPathTemplate: join('{testDir}', process.platform === 'linux' ? 'baselines' : 'local-baselines', '{arg}{ext}'),
  outputDir: './test-results/visual',
  timeout: 30_000,
  expect: { timeout: 10_000 },
  forbidOnly: !!process.env.CI,
  fullyParallel: true,
  workers: process.env.CI ? 2 : 1,
  reporter: 'list',
  use: {
    // Never looked up: gallery.ts answers every request of the page from the build.
    baseURL: 'https://gallery.test',
    deviceScaleFactor: 1,
    locale: 'vi-VN',
    timezoneId: 'Asia/Ho_Chi_Minh',
    colorScheme: 'light',
    contextOptions: { reducedMotion: 'reduce' },
    // Layout only, and everything on it is invented: safe to keep. No trace and no video.
    screenshot: 'only-on-failure',
  },
})
