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
  if (isMobile) await compose.getByLabel('Attach files').setInputFiles({
    name: 'reply.txt', mimeType: 'text/plain', buffer: Buffer.from('Reply attachment.'),
  });
  await compose.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText('Mail accepted for sending.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Conversation' })).toBeVisible();
  await expect(page.getByRole('article').getByRole('button', { name: 'Re: ' + subject + ' · me@example.com' })).toBeVisible();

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
  await page.getByRole('button', { name: 'Run checks' }).click();
  await expect(page.getByText('Mailbox database · Ready')).toBeVisible();
  await expect(page.getByText('Web Push keys · Check setup')).toBeVisible();
  await page.getByRole('button', { name: 'Show recent deliveries' }).click();
  await expect(page.getByText('No recent deliveries.')).toBeVisible();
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

test('Compose adds and removes files and Sent downloads the chosen attachment', async ({ page }) => {
  const subject = 'Attachment ' + randomUUID();
  await page.goto('/');
  await page.getByRole('button', { name: 'Compose' }).click();
  const compose = page.getByRole('dialog');
  await compose.getByLabel('To', { exact: true }).fill('sender@example.com');
  await compose.getByLabel('Subject').fill(subject);
  await compose.getByLabel('Message', { exact: true }).fill('Please see the attachment.');
  const content = Buffer.from('Attached file contents.');
  await compose.getByLabel('Attach files').setInputFiles([
    { name: 'include.txt', mimeType: 'text/plain', buffer: content },
    { name: 'remove.txt', mimeType: 'text/plain', buffer: Buffer.from('Do not send.') },
  ]);
  await expect(compose.getByText('include.txt', { exact: false })).toBeVisible();
  await compose.getByRole('button', { name: 'Remove remove.txt', exact: true }).click();
  await expect(compose.getByText('remove.txt')).toHaveCount(0);
  await compose.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText('Mail accepted for sending.')).toBeVisible();

  await page.getByRole('navigation').getByRole('button', { name: 'Sent' }).click();
  await page.getByRole('searchbox').fill(subject);
  await page.getByRole('button', { name: new RegExp(subject) }).click();
  const sent = page.getByRole('article');
  await expect(sent.getByRole('link', { name: 'remove.txt' })).toHaveCount(0);
  const attachment = sent.getByRole('link', { name: 'include.txt' });
  await expect(attachment).toBeVisible();
  const file = await page.request.get(await attachment.getAttribute('href'));
  expect(await file.body()).toEqual(content);
});

test('autosaved draft can be reopened in a fresh browser page', async ({ page, context }) => {
  const subject = 'Resume ' + randomUUID();
  await page.goto('/');
  await page.getByRole('button', { name: 'Compose' }).click();
  const editor = page.getByRole('dialog');
  await editor.getByLabel('To', { exact: true }).fill('sender@example.com');
  await editor.getByLabel('Subject').fill(subject);
  await editor.getByLabel('Message', { exact: true }).fill('I will finish this later.');
  await expect(editor.getByText('Draft saved', { exact: true })).toBeVisible();

  const reopened = await context.newPage();
  await reopened.goto('/');
  await reopened.getByRole('navigation').getByRole('button', { name: 'Drafts' }).click();
  await reopened.getByRole('searchbox').fill(subject);
  await reopened.getByRole('button', { name: new RegExp(subject) }).click();
  const restored = reopened.getByRole('dialog');
  await expect(restored.getByLabel('Message', { exact: true })).toHaveValue('I will finish this later.');
  await restored.getByRole('button', { name: 'Discard draft' }).click();
  await expect(reopened.getByRole('button', { name: new RegExp(subject) })).toHaveCount(0);
});

test('mailbox selector changes folders and alias choices in Compose', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('combobox', { name: 'Mailbox' }).selectOption('team');
  await page.getByRole('button', { name: 'Compose' }).click();
  const sender = page.getByRole('dialog').getByRole('combobox', { name: 'From' });
  await expect(sender).toHaveValue('team@example.com');
  await expect(sender.getByRole('option')).toHaveText(['team@example.com', 'support@example.com']);
  await sender.selectOption('support@example.com');
  await expect(sender).toHaveValue('support@example.com');
});

test('formatted reader keeps external images blocked until the user opts in', async ({ page, request }) => {
  const tag = randomUUID();
  const subject = 'Formatted ' + tag;
  const image = 'https://example.com/tracking.png';
  const raw = eml(subject, tag, 'Table preview</p><table><tr><td>Receipt details</td></tr></table>' +
    '<form><input name="unsafe-control"></form><p>More text ' +
    '<a href="/api/v1/private">Relative</a><a href="https://example.com/docs">Documentation</a>');
  expect((await importMail(request, raw)).status()).toBe(201);
  const requested = [];
  await page.route(image, async route => {
    requested.push(route.request().url());
    await route.fulfill({ status: 204, body: '' });
  });
  await page.goto('/');
  await page.getByRole('searchbox').fill(tag);
  await page.getByRole('button', { name: new RegExp(subject) }).click();
  await page.getByRole('button', { name: 'View formatted email' }).click();
  const frame = page.frameLocator('iframe[title="View formatted email"]');
  await expect(frame.getByRole('cell', { name: 'Receipt details' })).toBeVisible();
  await expect(frame.locator('form, input, img')).toHaveCount(0);
  await expect(frame.locator('a', { hasText: 'Relative' })).not.toHaveAttribute('href');
  await expect(frame.getByRole('link', { name: 'Documentation' })).toHaveAttribute('rel', 'noopener noreferrer');
  expect(requested).toEqual([]);
  await page.getByRole('button', { name: 'Load remote images' }).click();
  await expect(frame.locator('img')).toHaveAttribute('src', image);
  await expect.poll(() => requested.length).toBe(1);
  await page.getByRole('button', { name: 'View plain text' }).click();
  await expect(page.locator('iframe')).toHaveCount(0);
});

test('unified inbox stays selected while replying from the source mailbox alias', async ({ page, request }) => {
  const id = randomUUID();
  const subject = 'Unified reply ' + id;
  const raw = eml(subject, id);
  const delivery = await request.post('/cdn-cgi/local/email', {
    params: { from: 'sender@example.com', to: 'support@example.com' }, data: raw,
  });
  expect(delivery.ok(), await delivery.text()).toBe(true);
  await page.goto('/');
  const selection = page.getByRole('combobox', { name: 'Mailbox' });
  await expect(selection).toHaveValue('*');
  await page.getByRole('searchbox').fill(id);
  const item = page.getByRole('button', { name: new RegExp(subject) });
  await expect(item).toContainText('team@example.com');
  await item.click();
  await expect(selection).toHaveValue('*');
  await page.getByRole('button', { name: 'Reply', exact: true }).click();
  await expect(page.getByRole('dialog').getByRole('combobox', { name: 'From' })).toHaveValue('support@example.com');
});
