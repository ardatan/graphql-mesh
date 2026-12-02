import { defineConfig, devices } from '@playwright/test';

const externalBaseUrl = process.env.PLAYWRIGHT_BASE_URL;
const port = Number(process.env.PLAYWRIGHT_PORT || 4321);
const localBaseUrl = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: './src/tests',
  testMatch: '**/*.e2e.ts',
  outputDir: './playwright/out',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: [['html', { outputFolder: 'playwright/report', open: 'never' }], ['list']],

  use: {
    baseURL: externalBaseUrl || localBaseUrl,
    trace: 'retain-on-first-failure',
  },

  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],

  webServer: externalBaseUrl
    ? undefined
    : {
        command: `SITE_URL=${localBaseUrl} yarn build && yarn preview --force --host 127.0.0.1 --port ${port}`,
        cwd: import.meta.dirname,
        url: localBaseUrl,
        reuseExistingServer: !process.env.CI,
        timeout: 180_000,
        stdout: 'pipe',
        stderr: 'pipe',
      },
});
