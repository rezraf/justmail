import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './test/e2e',
  testMatch: 'demo.spec.js',
  use: { baseURL: 'http://127.0.0.1:8789' },
  projects: [
    { name: 'desktop demo', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile demo', use: { ...devices['Pixel 7'] } },
  ],
  webServer: {
    command: 'npm run demo',
    url: 'http://127.0.0.1:8789/justmail/',
  },
});
