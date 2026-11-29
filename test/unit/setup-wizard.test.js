import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

test('setup wizard writes deployable configuration and defaults to saving locally', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'justmail-setup-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await copyFile('wrangler.jsonc', join(directory, 'wrangler.jsonc'));
  const result = spawnSync(process.execPath, ['--', new URL('../../scripts/setup.mjs', import.meta.url).pathname, '--wizard'], {
    cwd: directory, encoding: 'utf8', input: ['mail.example.com', 'me@example.com', 'owner@example.com',
      'team.cloudflareaccess.com', 'a'.repeat(64), '', '', '', ''].join('\n'),
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Wrote wrangler.production.json/);
  const config = JSON.parse(await readFile(join(directory, 'wrangler.production.json'), 'utf8'));
  assert.equal(config.main, 'src/index.js');
  assert.deepEqual(config.routes, [{ pattern: 'mail.example.com', custom_domain: true }]);
  assert.equal(config.vars.MAILBOX_ADDRESS, 'me@example.com');
  assert.equal(config.vars.ACCESS_OWNER, 'owner@example.com');
});
