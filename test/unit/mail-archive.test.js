import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { createApp } from '../../src/index.js';
import { createTestDatabase } from './helpers/d1.js';

const exec = promisify(execFile);

async function mailbox(t) {
  const objects = new Map();
  const sends = [];
  let restores = 0;
  const env = {
    DB: await createTestDatabase(t), MAILBOX_ADDRESS: 'me@example.com',
    MAIL: {
      async put(key, bytes) { objects.set(key, new Uint8Array(bytes)); },
      async get(key) {
        const bytes = objects.get(key);
        return bytes && { body: new Response(bytes).body, arrayBuffer: async () => bytes.buffer.slice(0) };
      },
    },
    EMAIL: { async send(message) { sends.push(message); return { messageId: 'fixture-send' }; } },
  };
  const app = createApp(() => ({ email: 'owner@example.com' }));
  const server = createServer(async (incoming, outgoing) => {
    try {
      const chunks = [];
      for await (const chunk of incoming) chunks.push(chunk);
      const host = 'http://127.0.0.1:' + server.address().port;
      if (incoming.url.startsWith('/api/v1/backup/restore')) restores++;
      const response = await app.request(host + incoming.url, {
        method: incoming.method, headers: incoming.headers,
        ...(chunks.length ? { body: Buffer.concat(chunks) } : {}),
      }, env, { waitUntil() {} });
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      outgoing.writeHead(500).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  return {
    base, sends, restoreCount: () => restores,
    request(path, options = {}) {
      return fetch(base + '/api/v1' + path, { ...options, headers: { Origin: base, ...options.headers } });
    },
  };
}

test('archive CLI exports and verifies archive restore into a fresh mailbox without sending', async t => {
  const source = await mailbox(t);
  const destination = await mailbox(t);
  const directory = await mkdtemp(join(tmpdir(), 'justmail-archive-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const backup = join(directory, 'mail');
  const raw = 'From: sender@example.com\r\nTo: me@example.com\r\nSubject: Archive fixture\r\n' +
    'Message-Id: <archive-fixture@example.com>\r\n\r\nBody with archived text.\r\n';
  const incoming = await source.request('/import', {
    method: 'POST', body: raw, headers: { 'Content-Type': 'message/rfc822', 'X-Envelope-From': 'sender@example.com' },
  });
  assert.equal(incoming.status, 201);
  const { id } = await incoming.json();
  const change = await source.request('/messages/' + id, {
    method: 'PATCH', body: JSON.stringify({ folder: 'archive', read: true }), headers: { 'Content-Type': 'application/json' },
  });
  assert.equal(change.status, 204);
  const sentId = crypto.randomUUID();
  const binary = Uint8Array.of(0, 128, 255, 10);
  const reply = new FormData();
  reply.set('to', 'sender@example.com');
  reply.set('subject', 'Re: Archive fixture');
  reply.set('text', 'Reply with attachment.');
  reply.set('replyTo', id);
  reply.set('attachments', new Blob([binary]), 'fixture.bin');
  assert.equal((await source.request('/send', { method: 'POST', body: reply, headers: { 'Idempotency-Key': sentId } })).status, 202);

  const run = (mode, site) => exec(process.execPath, ['scripts/mail-archive.mjs', mode, backup], {
    env: { ...process.env, JUSTMAIL_URL: site }, timeout: 15_000,
  });
  assert.match((await run('export', source.base)).stdout, /Exported 2 messages/);
  assert.equal(await readFile(join(backup, id + '.eml'), 'utf8'), raw);
  assert.match((await run('verify', '')).stdout, /Verified 2 archive files/);
  assert.match((await run('restore', destination.base)).stdout, /Verified 2 restored and 0 existing/);
  assert.equal(destination.sends.length, 0);
  const received = await (await destination.request('/messages/' + id)).json();
  assert.equal(received.folder, 'archive');
  assert.equal(received.is_read, 1);
  const attached = await destination.request('/messages/' + sentId + '/attachments/0');
  assert.deepEqual(new Uint8Array(await attached.arrayBuffer()), binary);
  assert.equal((await destination.request('/messages/' + id + '/thread').then(response => response.json())).items.length, 2);

  assert.match((await run('restore', destination.base)).stdout, /Verified 0 restored and 2 existing/);
  assert.equal(destination.sends.length, 0);
  const previousPosts = destination.restoreCount();
  await writeFile(join(backup, id + '.eml'), 'corrupted archive');
  await assert.rejects(run('restore', destination.base), error => /Checksum mismatch/.test(error.stderr));
  assert.equal(destination.restoreCount(), previousPosts);
});
