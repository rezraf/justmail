import { createHash, randomUUID } from 'node:crypto';
import PostalMime from 'postal-mime';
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

test('multipart send persists binary attachments and fingerprints file content', async ({ request }) => {
  const id = randomUUID();
  const headers = { ...origin, 'Idempotency-Key': id };
  const content = Buffer.from([0, 127, 128, 255, 13, 10, 42]);
  const send = bytes => {
    const multipart = new FormData();
    multipart.append('to', from);
    multipart.append('subject', 'Attached ' + id);
    multipart.append('text', 'Here are the files.');
    multipart.append('attachments', new Blob([bytes], { type: 'application/octet-stream' }), 'réponse.bin');
    multipart.append('attachments', new Blob(['Second file'], { type: 'text/plain' }), 'notes.txt');
    return request.post('/api/v1/send', { headers, multipart });
  };
  const first = await send(content);
  expect(first.status(), await first.text()).toBe(202);
  expect(await (await send(content)).json()).toEqual(await first.json());
  const collision = await send(Buffer.from([1, ...content.subarray(1)]));
  expect(collision.status()).toBe(409);
  expect(await collision.json()).toEqual({ error: 'idempotency_conflict' });

  const path = '/api/v1/messages/' + id;
  const sent = await request.get(path);
  const message = await sent.json();
  expect(message).toMatchObject({ folder: 'sent', attachments: [
    { index: 0, name: 'réponse.bin', size: 7 }, { index: 1, name: 'notes.txt', size: 11 },
  ] });
  const download = await request.get(path + '/attachments/0');
  expect(download.headers()['content-disposition']).toBe("attachment; filename*=UTF-8''r%C3%A9ponse.bin");
  expect(await download.body()).toEqual(content);
  expect((await request.get(path + '/attachments/2')).status()).toBe(404);
  const mime = await request.get(path + '/raw');
  expect(mime.status()).toBe(200);
  const original = await PostalMime.parse(await mime.body());
  expect(original.subject).toBe('Attached ' + id);
  expect(Buffer.from(original.attachments[0].content)).toEqual(content);
});

test('outgoing attachment limits reject invalid files before creating a Sent record', async ({ request }) => {
  const key = randomUUID();
  const send = (file, count = 1) => {
    const multipart = new FormData();
    multipart.set('to', from);
    multipart.set('subject', 'Attachment rejected');
    multipart.set('text', 'Validation test.');
    for (let index = 0; index < count; index++) multipart.append('attachments', file, 'test.bin');
    return request.post('/api/v1/send', { headers: { ...origin, 'Idempotency-Key': key }, multipart });
  };
  const empty = await send(new Blob());
  expect(empty.status()).toBe(400);
  expect(await empty.json()).toEqual({ error: 'invalid_attachment' });
  const tooLarge = await send(new Blob([new Uint8Array(8 * 1024 * 1024 + 1)]));
  expect(tooLarge.status()).toBe(413);
  expect(await tooLarge.json()).toEqual({ error: 'attachment_limit' });
  const tooMany = await send(new Blob(['test']), 11);
  expect(tooMany.status()).toBe(413);
  expect(await tooMany.json()).toEqual({ error: 'attachment_limit' });
  expect((await request.get('/api/v1/messages/' + key)).status()).toBe(404);
});

test('deployment diagnostics report readiness without exposing mailbox content', async ({ request }) => {
  const response = await request.get('/api/v1/diagnostics');
  expect(response.status()).toBe(200);
  expect(response.headers()['cache-control']).toContain('no-store');
  expect(await response.json()).toEqual({ database: true, storage: true, sender: false, push: false });
});

test('finds full message text and groups replies even when the root arrives later', async ({ request }) => {
  const tag = randomUUID();
  const subject = 'Conversation ' + tag;
  const parent = '<root-' + tag + '@example.com>';
  const child = eml('Re: ' + subject, 'child-' + tag, 'Padding '.repeat(35) + 'Архитектура ' + tag)
    .replace('MIME-Version:', 'References: ' + parent + '\r\nIn-Reply-To: ' + parent + '\r\nMIME-Version:');
  const childResult = await importMail(request, child);
  const childId = (await childResult.json()).id;
  const rootResult = await importMail(request, eml(subject, 'root-' + tag));
  const rootId = (await rootResult.json()).id;
  const sameSubject = await importMail(request, eml(subject, 'unrelated-' + tag));
  const unrelatedId = (await sameSubject.json()).id;
  expect(childResult.status()).toBe(201);
  expect(rootResult.status()).toBe(201);
  expect(sameSubject.status()).toBe(201);

  const search = await request.get('/api/v1/messages', { params: { q: 'АРХИТЕКТУРА ' + tag } });
  expect((await search.json()).items.map(item => item.id)).toEqual([childId]);
  const replyKey = randomUUID();
  const reply = await request.post('/api/v1/send', {
    headers: { ...origin, 'Idempotency-Key': replyKey },
    data: { to: from, subject: 'Re: ' + subject, text: 'Acknowledged.', replyTo: childId },
  });
  expect(reply.status(), await reply.text()).toBe(202);
  const conversation = await request.get('/api/v1/messages/' + rootId + '/thread');
  const ids = (await conversation.json()).items.map(item => item.id);
  expect(new Set(ids)).toEqual(new Set([childId, rootId, replyKey]));
  expect(ids).not.toContain(unrelatedId);
});

test('draft revisions protect parallel edits and accepted sends remove only the submitted draft', async ({ request }) => {
  const id = randomUUID();
  const path = '/api/v1/drafts/' + id;
  const draft = { recipient: from, subject: 'Draft ' + id, body: 'First revision', revision: 0 };
  const save = data => request.put(path, { headers: origin, data });
  expect(await (await save(draft)).json()).toMatchObject({ id, revision: 1, body: draft.body });
  expect(await (await save({ ...draft, revision: 1, body: 'Second revision' })).json()).toMatchObject({ id, revision: 2 });
  expect((await save({ ...draft, revision: 1, body: 'Stale tab' })).status()).toBe(409);
  expect(await (await request.get(path)).json()).toMatchObject({ body: 'Second revision' });

  const send = revision => request.post('/api/v1/send', {
    headers: { ...origin, 'Idempotency-Key': id },
    data: { to: from, subject: draft.subject, text: 'Second revision', draftId: id, draftRevision: revision },
  });
  expect(await (await send(1)).json()).toEqual({ error: 'draft_conflict' });
  expect((await send(2)).status()).toBe(202);
  expect((await request.get(path)).status()).toBe(404);
  expect((await send(2)).status()).toBe(202);
});

test('isolates mailbox mail and enables only allowed aliases for replies', async ({ request }) => {
  const tag = randomUUID();
  const subject = 'Mailboxes ' + tag;
  const raw = eml(subject, tag);
  const delivery = await request.post('/cdn-cgi/local/email', { params: { from, to: 'support@example.com' }, data: raw });
  expect(delivery.ok(), await delivery.text()).toBe(true);
  const mainImport = await importMail(request, raw);
  expect(mainImport.status()).toBe(201);
  const { id: mainId } = await mainImport.json();
  const teamList = await request.get('/api/v1/messages', { params: { mailbox: 'team', q: tag } });
  const [teamMessage] = (await teamList.json()).items;
  expect(teamMessage).toMatchObject({ recipient: 'support@example.com', mailbox_id: 'team' });
  expect(teamMessage.id).not.toBe(mainId);
  const thread = await request.get('/api/v1/messages/' + mainId + '/thread');
  expect((await thread.json()).items.map(item => item.id)).toEqual([mainId]);

  const key = randomUUID();
  const send = fields => request.post('/api/v1/send', { headers: { ...origin, 'Idempotency-Key': key },
    data: { to: from, subject, text: 'Thanks', replyTo: teamMessage.id, ...fields } });
  expect(await (await send({ from: 'receipts@example.com' })).json()).toEqual({ error: 'invalid_sender' });
  expect(await (await send({ mailbox: 'default' })).json()).toEqual({ error: 'mailbox_missing' });
  expect((await send({})).status()).toBe(202);
  expect(await (await request.get('/api/v1/messages/' + key)).json())
    .toMatchObject({ mailbox_id: 'team', sender: 'support@example.com', folder: 'sent' });
});

test('provider imports route to their selected mailbox and expose sync status', async ({ request }) => {
  const tag = randomUUID();
  const raw = eml('Provider ' + tag, tag).replace('To: me@example.com', 'To: remote-alias@example.com');
  const imported = await request.post('/api/v1/import', { data: raw, headers: {
    ...origin, 'Content-Type': 'message/rfc822', 'X-Envelope-From': from, 'X-Mailbox': 'provider',
  } });
  expect(imported.status()).toBe(201);
  const { id } = await imported.json();
  expect(await (await request.get('/api/v1/messages/' + id)).json())
    .toMatchObject({ mailbox_id: 'provider', recipient: 'remote-alias@example.com' });
  const status = { mailbox: 'provider', state: 'completed', imported: 1, existing: 0, remaining: 2 };
  expect((await request.post('/api/v1/connectors/imap', { headers: origin, data: status })).status()).toBe(204);
  const reported = await request.get('/api/v1/connectors/imap?mailbox=provider');
  expect((await reported.json()).status).toMatchObject({ state: 'completed', imported: 1, existing: 0, remaining: 2 });
  const send = await request.post('/api/v1/send', { headers: { ...origin, 'Idempotency-Key': randomUUID() },
    data: { to: from, subject: 'Provider reply', text: 'Test', replyTo: id } });
  expect(await send.json()).toEqual({ error: 'smtp_unconfigured' });
});

test('restoring into Cloudflare storage preserves exact MIME, folder and read state', async ({ request }) => {
  const tag = randomUUID();
  const mime = eml('Restored ' + tag, 'restore-' + tag);
  const id = createHash('sha256').update(mime).digest('hex');
  const record = { id, checksum: id, folder: 'archive', is_read: 1, direction: 'received',
    sender: from, recipient: to, received_at: Date.now(), thread_refs: ['<restore-' + tag + '@example.com>'] };
  const restore = () => {
    const multipart = new FormData();
    multipart.set('record', JSON.stringify(record));
    multipart.set('message', new Blob([mime], { type: 'message/rfc822' }), id + '.eml');
    return request.post('/api/v1/backup/restore', { headers: origin, multipart });
  };
  const restored = await restore();
  expect(restored.status(), await restored.text()).toBe(201);
  expect((await restore()).status()).toBe(200);
  const fresh = await request.get('/api/v1/messages/' + id);
  expect(await fresh.json()).toMatchObject({ folder: 'archive', is_read: 1, received_at: record.received_at });
  const original = await request.get('/api/v1/messages/' + id + '/raw');
  expect(await original.text()).toBe(mime);
});

test('unified inbox returns matching messages from every readable mailbox', async ({ request }) => {
  const tag = randomUUID();
  const raw = eml('Unified ' + tag, tag);
  const first = await importMail(request, raw);
  expect(first.status()).toBe(201);
  const second = await request.post('/api/v1/import', { data: raw,
    headers: { ...origin, 'Content-Type': 'message/rfc822', 'X-Envelope-From': from, 'X-Mailbox': 'team' } });
  expect(second.status()).toBe(201);
  const unified = await request.get('/api/v1/messages', { params: { mailbox: '*', q: tag } });
  expect(unified.status()).toBe(200);
  expect((await unified.json()).items.map(item => item.mailbox_id).sort()).toEqual(['default', 'team']);
});
