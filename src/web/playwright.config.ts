import { defineConfig, devices } from '@playwright/test';
export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60000,
  expect: { timeout: 10000 },
  outputDir: '../../test-artifacts/playwright',
  reporter: [
    ['list'],
    [
      'json',
      {
        outputFile:
          process.env.PLAYWRIGHT_JSON_OUTPUT_FILE || '../../test-artifacts/browser-report.json'
      }
    ]
  ],
  use: {
    headless: true,
    ignoreHTTPSErrors: false,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    actionTimeout: 10000
  },
  projects: [
    {
      name: 'production-compose',
      testMatch: '**/compose/**/*.spec.ts',
      timeout: 90000,
      use: { browserName: 'chromium' }
    },
    {
      name: 'harness-chromium',
      testMatch: '**/harness/**/*.spec.ts',
      use: { browserName: 'chromium' }
    },
    {
      name: 'integration-chromium',
      testMatch: '**/integration/**/*.spec.ts',
      use: { browserName: 'chromium' }
    },
    {
      name: 'chromium',
      testMatch: '**/e2e/**/*.spec.ts',
      use: { ...devices['Desktop Chrome'], browserName: 'chromium' }
    },
    {
      name: 'chromium-mobile',
      testMatch: '**/e2e/**/*.spec.ts',
      use: { ...devices['Pixel 7'], browserName: 'chromium' }
    },
    {
      name: 'webkit',
      testMatch: '**/compatibility/**/*.spec.ts',
      use: { ...devices['Desktop Safari'], browserName: 'webkit' }
    },
    {
      name: 'webkit-mobile',
      testMatch: '**/compatibility/**/*.spec.ts',
      use: { ...devices['iPhone 13'], browserName: 'webkit' }
    }
  ]
});
