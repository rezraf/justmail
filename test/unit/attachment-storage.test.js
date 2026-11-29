import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { createApp } from '../../src/index.js';

test('a partial attachment storage failure sends nothing and lets the identical key retry', async t => {
  const database = new DatabaseSync(':memory:');
  t.after(() => database.close());
  const migrations = new URL('../../migrations/', import.meta.url);
  for (const name of (await readdir(migrations)).sort()) database.exec(await readFile(new URL(name, migrations), 'utf8'));
  const files = new Map();
  const sends = [];
  let failWrite = true;
  const origin = 'https://mail.example.com';
  const env = {
    DB: {
      prepare(sql) {
        const query = database.prepare(sql);
        return { bind: (...params) => ({
          first: async () => query.get(...params),
          run: async () => ({ meta: query.run(...params) }),
        }) };
      },
      async batch(statements) {
        database.exec('BEGIN');
        try {
          const results = await Promise.all(statements.map(statement => statement.run()));
          database.exec('COMMIT');
          return results;
        } catch (error) {
          database.exec('ROLLBACK');
          throw error;
        }
      },
    },
    MAIL: {
      async put(key, bytes) {
        if (key.endsWith('/1') && failWrite) throw new Error('Synthetic R2 failure');
        files.set(key, bytes);
      },
      async delete(keys) {
        for (const key of keys) files.delete(key);
      },
    },
    EMAIL: {
      async send(payload) {
        sends.push(payload);
        return { messageId: 'fixture-message' };
      },
    },
    MAILBOX_ADDRESS: 'me@example.com',
  };

  const app = createApp(() => ({ email: 'owner@example.com' }));
  const key = randomUUID();
  const binary = Uint8Array.of(0, 128, 255);
  const send = () => {
    const body = new FormData();
    body.set('to', 'recipient@example.com');
    body.set('subject', 'Retry');
    body.set('text', 'Test storage failure.');
    body.append('attachments', new Blob(['Example text'], { type: 'text/plain' }), 'one.txt');
    body.append('attachments', new Blob([binary]), 'two.bin');
    return app.request(origin + '/api/v1/send', {
      method: 'POST', body, headers: { Origin: origin, 'Idempotency-Key': key },
    }, env);
  };

  const failed = await send();
  assert.equal(failed.status, 503);
  assert.deepEqual(await failed.json(), { error: 'attachment_storage_failed' });
  assert.equal(sends.length, 0);
  assert.equal(files.size, 0);
  assert.equal((await app.request(origin + '/api/v1/messages/' + key, {}, env)).status, 404);

  failWrite = false;
  const accepted = await send();
  assert.equal(accepted.status, 202);
  assert.deepEqual(await accepted.json(), { id: key, providerId: 'fixture-message' });
  assert.equal((await send()).status, 202);
  assert.equal(sends.length, 1);
  assert.deepEqual(sends[0].attachments, [
    { filename: 'one.txt', type: 'text/plain', disposition: 'attachment', content: 'RXhhbXBsZSB0ZXh0' },
    { filename: 'two.bin', type: 'application/octet-stream', disposition: 'attachment', content: 'AID/' },
  ]);
});
