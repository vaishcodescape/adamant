import { defineConfig } from 'playwright/test'

export default defineConfig({
  testDir: './electron',
  testMatch: '**/*.e2e.ts',
  timeout: 60_000,
  retries: 0,
  workers: 1,
  reporter: [
    ['list'],
    ['junit', { outputFile: '../../reports/junit/e2e-tests.xml' }],
    ['html', { outputFolder: '../../reports/e2e-html', open: 'never' }],
  ],
  outputDir: '../../test-results',
})
