import { defineConfig } from '@playwright/test'

// Measures navigation in the built staff application on synthetic answers and prints a table. A report, never a gate:
// the numbers depend on the machine. docs/design/screen-patterns.md, "Measuring navigation".
//   bun run build && bun run measure:navigation
export default defineConfig({
  testDir: './measure',
  outputDir: './test-results/measure',
  timeout: 30 * 60_000,
  expect: { timeout: 10_000 },
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: 'https://staff.test',
    viewport: { width: 1363, height: 768 },
    deviceScaleFactor: 1,
    locale: 'vi-VN',
    timezoneId: 'Asia/Ho_Chi_Minh',
  },
})
