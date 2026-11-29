import { defineConfig, devices } from '@playwright/test';

const mailboxes = [
  { id: 'default', address: 'me@example.com', mode: 'cloudflare' },
  { id: 'team', address: 'team@example.com', mode: 'cloudflare', aliases: [
    { address: 'support@example.com', send: true }, { address: 'receipts@example.com' },
  ] },
  { id: 'provider', address: 'remote@example.com', mode: 'imap-smtp', aliases: [
    { address: 'remote-alias@example.com', send: true },
  ] },
];

export default defineConfig({
  testDir: './test/e2e',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: { baseURL: 'http://127.0.0.1:8788', trace: 'retain-on-failure' },
  projects: [
    { name: 'api', testMatch: 'api.spec.js' },
    { name: 'desktop', testMatch: 'mailbox.spec.js', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile', testMatch: 'mailbox.spec.js', use: { ...devices['Pixel 7'] } },
  ],
  webServer: {
    command: `npm run dev -- --port 8788 --ip 127.0.0.1 --var 'MAILBOXES:${JSON.stringify(mailboxes)}'`,
    url: 'http://127.0.0.1:8788/api/v1/session',
    timeout: 60_000,
    env: { WRANGLER_SEND_METRICS: 'false' },
  },
});
