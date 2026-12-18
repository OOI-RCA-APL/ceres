import { defineConfig, devices } from '@playwright/test'

import type { ZoomOption } from './e2e/fixtures'

export default defineConfig<ZoomOption>({
  testDir: 'e2e',
  forbidOnly: process.env.CI != null,
  reporter:
    process.env.CI != null
      ? [['list'], ['junit', { outputFile: 'e2e-results/junit.xml' }]]
      : 'list',
  outputDir: 'e2e-results/artifacts',
  use: {
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    // The console zoomed out, over the tests that measure layout and follow the pointer, since
    // zoom draws CSS pixels at another size than the pointer reports.
    {
      name: 'chromium-zoomed',
      use: { ...devices['Desktop Chrome'], zoom: 0.8 },
      testMatch: ['buttons.test.ts', 'layout.test.ts', 'engine.test.ts', 'widget-setup.test.ts'],
    },
  ],
})
