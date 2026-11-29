import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import { createApp } from '../../src/index.js';
import { deliverWebhooks } from '../../src/webhooks.js';
import { createTestDatabase } from './helpers/d1.js';

const origin = 'https://mail.example.com';
const ctx = { waitUntil() {} };
const raw = [
  'From: sender@example.com', 'To: me@example.com', 'Subject: Private subject',
  'Message-ID: <fixture@example.com>', '', 'Private body', '',
].join('\r\n');
const importOptions = {
  method: 'POST',
  headers: { Origin: origin, 'Content-Type': 'message/rfc822', 'X-Envelope-From': 'sender@example.com' },
  body: raw,
};

test('new mail queues one signed event that retries with the same ID and logs HTTP outcomes', async t => {
  const endpoint = 'https://hooks.example.com/incoming';
  const secret = 'test-secret-that-is-at-least-32-characters';
  const env = {
    DB: await createTestDatabase(t), MAIL: { put: async () => {} }, MAILBOX_ADDRESS: 'me@example.com',
    WEBHOOKS: [{ id: 'receipt', url: endpoint }],
    WEBHOOK_SECRETS: JSON.stringify({ receipt: secret }),
  };
  const app = createApp(() => ({ email: 'owner@example.com' }));
  const request = (path, options) => app.request(origin + '/api/v1' + path, options, env, ctx);
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    assert.equal(target, endpoint);
    assert.equal(init.redirect, 'error');
    const mac = createHmac('sha256', secret).update(init.headers['JustMail-Timestamp'] + '.' + init.body).digest('hex');
    assert.equal(init.headers['JustMail-Signature'], 'v1=' + mac);
    calls.push(JSON.parse(init.body));
    return new Response(null, { status: calls.length === 1 ? 503 : 204 });
  });

  const first = await request('/import', importOptions);
  assert.equal(first.status, 201);
  const { id } = await first.json();
  assert.equal((await request('/import', importOptions)).status, 200);
  const deliveryPath = '/webhooks/deliveries/' + id + '.receipt';
  const { items } = await (await request('/webhooks/deliveries')).json();
  assert.equal(items.length, 1);
  assert.equal(calls.length, 0);
  const now = items[0].updated_at;
  await Promise.all([deliverWebhooks(env, now), deliverWebhooks(env, now)]);
  assert.equal(calls.length, 1);
  await deliverWebhooks(env, now + 59_000);
  assert.equal(calls.length, 1);
  await deliverWebhooks(env, now + 60_000);
  assert.deepEqual(calls, Array(2).fill({
    id: id + '.receipt', type: 'message.received', occurredAt: now, mailboxId: 'default', messageId: id,
  }));
  const log = await (await request(deliveryPath)).json();
  assert.equal(log.delivery.status, 'delivered');
  assert.deepEqual(log.attempts.map(({ outcome, http_status }) => [outcome, http_status]), [
    ['http_error', 503], ['accepted', 204],
  ]);
});

test('scopes prevent an import token from reading and a read token from crossing mailbox boundaries', async t => {
  const env = {
    DB: await createTestDatabase(t), MAIL: { put: async () => {} }, MAILBOX_ADDRESS: 'me@example.com',
    MAILBOXES: [
      { id: 'default', address: 'me@example.com', mode: 'cloudflare' },
      { id: 'isolated', address: 'isolated@example.com', mode: 'cloudflare' },
    ],
  };
  let identity = { email: 'owner@example.com' };
  const app = createApp(() => identity);
  const request = (path, options) => app.request(origin + '/api/v1' + path, options, env, ctx);
  const privateMessage = await request('/import', { ...importOptions, headers: { ...importOptions.headers, 'X-Mailbox': 'isolated' } });
  assert.equal(privateMessage.status, 201);
  const hidden = (await privateMessage.json()).id;
  identity = { service: true, grant: { mailboxes: ['default'], scopes: ['import'] } };
  const imported = await request('/import', importOptions);
  assert.equal(imported.status, 201);
  const owned = (await imported.json()).id;
  assert.equal((await request('/messages')).status, 403);
  assert.equal((await request('/messages/' + owned)).status, 404);
  identity.grant.scopes = ['read'];
  assert.equal((await request('/messages/' + owned)).status, 200);
  const unified = await request('/messages?mailbox=*');
  assert.deepEqual((await unified.json()).items.map(item => item.id), [owned]);
  assert.equal((await request('/messages?mailbox=isolated')).status, 403);
  for (const variant of ['', '/thread', '/raw', '/attachments/0']) {
    assert.equal((await request('/messages/' + hidden + variant)).status, 404, variant);
  }
  assert.equal((await request('/webhooks/deliveries')).status, 403);
  assert.equal((await request('/messages/' + owned, {
    method: 'PATCH', headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ read: true }),
  })).status, 404);
  assert.equal((await request('/import', importOptions)).status, 403);
  assert.equal((await request('/send', {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
    body: JSON.stringify({ to: 'sender@example.com', subject: 'Test', text: 'Test' }),
  })).status, 403);
});
