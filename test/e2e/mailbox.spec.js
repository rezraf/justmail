import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { eml, importMail } from './fixtures.js';

test('reads, replies to and archives mail', async ({ page, request, isMobile }) => {
  const tag = randomUUID();
  const subject = 'Invoice ' + tag;
  expect((await importMail(request, eml(subject, tag))).status()).toBe(201);
  await page.goto('/');
  await page.getByRole('searchbox').fill(tag);
  await page.getByRole('button', { name: new RegExp(subject) }).click();
  await expect(page.getByRole('heading', { name: subject })).toBeVisible();
  await expect(page.getByRole('article').getByText('Delivery confirmed.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'receipt.txt' })).toBeVisible();
  await page.getByRole('button', { name: 'Reply', exact: true }).click();
  const compose = page.getByRole('dialog');
  await expect(compose.getByLabel('To', { exact: true })).toHaveValue('replies@example.com');
  await expect(compose.getByLabel('Subject')).toHaveValue('Re: ' + subject);
  await compose.getByLabel('Message', { exact: true }).fill('Received, thank you.');
  await compose.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText('Mail accepted for sending.')).toBeVisible();

  await page.locator('#reader').getByRole('button', { name: 'Archive', exact: true }).click();
  await expect(page.getByRole('heading', { name: subject })).toHaveCount(0);
  await page.getByRole('navigation').getByRole('button', { name: 'Archive' }).click();
  await page.getByRole('searchbox').fill(tag);
  await page.getByRole('button', { name: new RegExp(subject) }).click();
  if (isMobile) {
    await page.getByRole('button', { name: 'Back to messages' }).click();
    await expect(page.getByRole('button', { name: new RegExp(subject) })).toBeFocused();
  }
});

test('language selection persists, PWA starts and key screens pass an accessibility scan', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Inbox' })).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations.map(issue => issue.id)).toEqual([]);
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('combobox', { name: 'Language' }).selectOption('ru');
  await expect(page.getByRole('dialog', { name: 'Настройки' })).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations.map(issue => issue.id)).toEqual([]);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Входящие' })).toBeVisible();
  expect(await page.evaluate(async () => (await navigator.serviceWorker.ready).active.state)).toBe('activated');
  const manifest = await page.request.get('/manifest.webmanifest');
  const { display, icons } = await manifest.json();
  expect(display).toBe('standalone');
  for (const icon of icons) {
    const asset = await page.request.get(icon.src);
    expect(asset.status()).toBe(200);
    const png = await asset.body();
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    expect(icon.sizes).toBe(png.readUInt32BE(16) + 'x' + png.readUInt32BE(20));
  }
});
