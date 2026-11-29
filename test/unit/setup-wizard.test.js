import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

test('setup wizard writes deployable configuration and defaults to saving locally', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'justmail-setup-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await copyFile('wrangler.jsonc', join(directory, 'wrangler.jsonc'));
  const result = spawnSync(process.execPath, ['--', new URL('../../scripts/setup.mjs', import.meta.url).pathname, '--wizard'], {
    cwd: directory, encoding: 'utf8', input: ['mail.example.com', 'me@example.com', 'owner@example.com',
      'team.cloudflareaccess.com', 'a'.repeat(64), '', '', '', '', ''].join('\n'),
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Wrote wrangler.production.json/);
  const config = JSON.parse(await readFile(join(directory, 'wrangler.production.json'), 'utf8'));
  assert.equal(config.main, 'src/index.js');
  assert.deepEqual(config.routes, [{ pattern: 'mail.example.com', custom_domain: true }]);
  assert.equal(config.vars.MAILBOX_ADDRESS, 'me@example.com');
  assert.equal(config.vars.ACCESS_OWNER, 'owner@example.com');
});

test('provider-only setup omits Email Sending; mixed setup allows only Cloudflare send-enabled addresses', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'justmail-modes-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await copyFile('wrangler.jsonc', join(directory, 'wrangler.jsonc'));
  const run = async (...args) => {
    const result = spawnSync(process.execPath, ['--', new URL('../../scripts/setup.mjs', import.meta.url).pathname,
      '--config-only', '--host', 'mail.example.com', '--mailbox', 'me@example.com',
      '--owner', 'owner@example.com', '--team', 'team.cloudflareaccess.com', '--aud', 'a'.repeat(64), ...args], {
      cwd: directory, encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(await readFile(join(directory, 'wrangler.production.json'), 'utf8'));
  };
  const provider = await run('--mode', 'imap-smtp');
  assert.deepEqual(provider.send_email, []);
  assert.equal(provider.vars.MAILBOXES[0].mode, 'imap-smtp');
  await writeFile(join(directory, 'mailboxes.json'), JSON.stringify([
    { id: 'default', address: 'me@example.com', mode: 'imap-smtp' },
    { id: 'team', address: 'team@example.com', mode: 'cloudflare',
      aliases: [{ address: 'support@example.com', send: true }, { address: 'receipts@example.com' }] },
  ]));
  const mixed = await run('--mailboxes', 'mailboxes.json');
  assert.deepEqual(mixed.send_email[0].allowed_sender_addresses, ['team@example.com', 'support@example.com']);
});
