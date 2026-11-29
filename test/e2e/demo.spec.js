import { expect, test } from '@playwright/test';

test('static demo works under the project path without contacting a mail backend', async ({ page }) => {
  const unexpected = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.origin !== 'http://127.0.0.1:8789' || !url.pathname.startsWith('/justmail/')) unexpected.push(request.url());
  });
  await page.goto('/justmail/');
  await expect(page.getByText('All messages are fictional.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Deploy your own JustMail' })).toHaveAttribute('href', /#deploy-your-own$/);
  await expect(page.getByRole('button', { name: /Sam Altman.*A calmer inbox/ })).toBeVisible();
  await page.getByRole('searchbox').fill('privacy defaults');
  await expect(page.getByRole('button', { name: /Sam Altman/ })).toHaveCount(0);
  await page.getByRole('button', { name: /Dario Amodei.*privacy defaults/ }).click();
  await page.getByRole('button', { name: 'Reply', exact: true }).click();
  await expect(page.getByRole('dialog').getByRole('combobox', { name: 'From' })).toHaveValue('notes@example.com');
  await page.getByRole('dialog').getByRole('textbox', { name: 'Message', exact: true }).fill('This is a local demo reply.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText('Added to Sent in this demo.')).toBeVisible();
  await page.getByRole('button', { name: 'Sent', exact: true }).click();
  await expect(page.getByRole('button', { name: /This is a local demo reply/ })).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: 'Sent', exact: true }).click();
  await expect(page.getByRole('button', { name: /What should the quickstart answer/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /This is a local demo reply/ })).toHaveCount(0);
  expect(unexpected).toEqual([]);
});
