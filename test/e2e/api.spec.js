import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { eml, from, importMail, origin, to } from './fixtures.js';

test('SMTP delivers into searchable inbox and lets the client retrieve original bytes and attachments', async ({ request }) => {
  const tag = randomUUID();
  const subject = 'Привет ' + tag;
  const raw = eml('=?UTF-8?B?' + Buffer.from(subject).toString('base64') + '?=', tag);
  const delivery = await request.post('/cdn-cgi/local/email', { params: { from, to }, data: raw });
  expect(delivery.ok(), await delivery.text()).toBe(true);
  const search = await request.get('/api/v1/messages', { params: { q: 'ПРИВЕТ ' + tag } });
  const inbox = await search.json();
  expect(inbox.items).toHaveLength(1);
  const [{ id }] = inbox.items;
  const detail = await (await request.get('/api/v1/messages/' + id)).json();
  expect(detail).toMatchObject({ subject, reply_to: 'replies@example.com', is_read: 0, attachments: [{ name: 'receipt.txt' }] });
  expect(detail.body).toContain('Delivery confirmed.');
  expect(detail.body).not.toContain('tracking.png');
  const download = await request.get('/api/v1/messages/' + id + '/raw');
  expect(download.headers()['cache-control']).toBe('private, no-store');
  expect(download.headers()['content-disposition']).toMatch(/^attachment/);
  expect(await download.text()).toContain('Receipt 123');
  const attachment = await request.get('/api/v1/messages/' + id + '/attachments/0');
  expect(attachment.headers()['content-type']).toBe('application/octet-stream');
  expect((await attachment.text()).trim()).toBe('Receipt 123');
});

test('repeated imports create one message and read/archive state persists', async ({ request }) => {
  const tag = randomUUID();
  const raw = eml(tag, tag);
  const batched = await Promise.all([importMail(request, raw), importMail(request, raw)]);
  expect(batched.map(response => response.status()).sort()).toEqual([200, 201]);
  const [a, b] = await Promise.all(batched.map(response => response.json()));
  expect(a.id).toBe(b.id);
  const url = '/api/v1/messages/' + a.id;
  expect((await request.patch(url, { headers: { Origin: 'https://example.org' }, data: { folder: 'trash' } })).status()).toBe(403);
  expect((await request.patch(url, { headers: origin, data: { folder: 'sent' } })).status()).toBe(400);
  expect((await request.patch(url, { headers: origin, data: { read: true, folder: 'archive' } })).status()).toBe(204);
  expect(await (await request.get(url)).json()).toMatchObject({ folder: 'archive', is_read: 1 });
  const inbox = await (await request.get('/api/v1/messages', { params: { q: tag } })).json();
  expect(inbox.items).toEqual([]);
});

test('outbound idempotency returns one Sent record and rejects conflicting use', async ({ request }) => {
  const id = randomUUID();
  const data = { to: from, subject: 'Test ' + id, text: 'A local message.' };
  const headers = { ...origin, 'Idempotency-Key': id };
  const send = () => request.post('/api/v1/send', { headers, data });
  expect((await send()).status()).toBe(202);
  expect((await (await send()).json()).id).toBe(id);
  expect((await request.post('/api/v1/send', { headers, data: { ...data, text: 'Changed' } })).status()).toBe(409);
  const sent = await (await request.get('/api/v1/messages', { params: { folder: 'sent', q: id } })).json();
  expect(sent.items.map(item => item.id)).toEqual([id]);
});

test('malformed and oversized requests fail before storage', async ({ request }) => {
  expect((await request.post('/api/v1/send', { headers: origin, data: {} })).status()).toBe(400);
  expect((await request.post('/api/v1/import', { headers: origin, data: {} })).status()).toBe(415);
  expect((await importMail(request, 'x'.repeat(10 * 1024 * 1024 + 1))).status()).toBe(413);
  expect((await request.get('/api/v1/messages?cursor=junk')).status()).toBe(400);
});

test('pagination returns matching rows once across the page boundary', async ({ request }) => {
  const tag = randomUUID();
  for (let start = 0; start < 41; start += 8) {
    const calls = Array.from({ length: Math.min(8, 41 - start) }, (_, offset) => {
      const id = tag + '-' + (start + offset);
      return importMail(request, eml(tag, id));
    });
    for (const response of await Promise.all(calls)) expect(response.status()).toBe(201);
  }
  const firstResponse = await request.get('/api/v1/messages', { params: { q: tag } });
  const first = await firstResponse.json();
  expect(first.items).toHaveLength(40);
  const lastResponse = await request.get('/api/v1/messages', { params: { q: tag, cursor: first.cursor } });
  const last = await lastResponse.json();
  expect(last.items).toHaveLength(1);
  expect(last.cursor).toBeNull();
  expect(new Set([...first.items, ...last.items].map(item => item.id)).size).toBe(41);
});
