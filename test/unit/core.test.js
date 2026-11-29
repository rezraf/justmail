import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createApp } from '../../src/index.js';
import { validateSubscription } from '../../src/push.js';
import { catalog } from '../../public/i18n.js';

test('production paths require signed Cloudflare credentials before accessing assets or storage', async () => {
  const app = createApp();
  for (const path of ['/', '/sw.js', '/api/v1/messages']) {
    const result = await app.request('https://mail.example.com' + path, {}, {});
    assert.equal(result.status, 401);
    assert.equal(result.headers.get('cache-control'), 'private, no-store');
  }
});

test('push subscriptions accept expected browser providers and reject unrelated destinations', () => {
  const keys = { p256dh: 'B' + 'A'.repeat(86), auth: 'A'.repeat(22) };
  for (const host of ['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com']) {
    const endpoint = 'https://' + host + '/endpoint';
    assert.deepEqual(validateSubscription({ endpoint, keys }), { endpoint, keys });
  }
  for (const endpoint of ['http://fcm.googleapis.com/push', 'https://push.apple.com.example.com/push',
    'https://fcm.googleapis.com:8443/push', 'https://person@fcm.googleapis.com/push', 'https://127.0.0.1/push']) {
    assert.equal(validateSubscription({ endpoint, keys }), null);
  }
});

test('translation catalogs cover every English string and every static UI label', async () => {
  const html = await readFile(new URL('../../public/index.html', import.meta.url), 'utf8');
  const keys = Object.keys(catalog.en).sort();
  for (const [lang, strings] of Object.entries(catalog)) {
    assert.deepEqual(Object.keys(strings).sort(), keys, lang);
    for (const [, key] of html.matchAll(/data-t(?:-label|-placeholder)?="([^"]+)"/g)) {
      assert.ok(strings[key]?.trim(), lang + ': ' + key);
    }
  }
});

test('Access verifies JWT signature, application audience, expiry and mailbox identity', async context => {
  const { generateKeyPair, exportJWK, SignJWT } = await import('jose');
  const pair = await generateKeyPair('RS256');
  const impostor = await generateKeyPair('RS256');
  const jwk = { ...await exportJWK(pair.publicKey), kid: 'test', alg: 'RS256' };
  const issuer = 'https://test-team.cloudflareaccess.com';
  const aud = 'abcd'.repeat(16);
  const env = {
    MAILBOX_ADDRESS: 'mail@example.com',
    ACCESS_TEAM: 'test-team.cloudflareaccess.com',
    ACCESS_OWNER: 'owner@example.com',
    ACCESS_AUD: aud,
    ACCESS_SERVICE_ID: 'test.access',
  };
  context.mock.method(globalThis, 'fetch', async url => {
    assert.equal(String(url), issuer + '/cdn-cgi/access/certs');
    return Response.json({ keys: [jwk] });
  });

  const owner = { type: 'app', email: env.ACCESS_OWNER, sub: 'test-owner' };
  const sign = (claims, audience = aud, key = pair.privateKey, expires = '5m') => new SignJWT(claims)
    .setProtectedHeader({ alg: 'RS256', kid: 'test' })
    .setIssuer(issuer).setAudience(audience).setIssuedAt().setExpirationTime(expires).sign(key);
  const app = createApp();
  const session = (token, path = '/api/v1/session') => app.request('https://mail.example.com' + path, {
    headers: { 'Cf-Access-Jwt-Assertion': token },
  }, env);

  assert.deepEqual(await (await session(await sign(owner))).json(), { address: env.MAILBOX_ADDRESS, pushKey: null });
  for (const invalid of [
    await sign({ ...owner, email: 'other@example.com' }),
    await sign(owner, 'another-app'),
    await sign(owner, aud, impostor.privateKey),
    await sign(owner, aud, pair.privateKey, 0),
    await sign({ ...owner, type: 'org' }),
  ]) assert.equal((await session(invalid)).status, 401);

  const service = await sign({ type: 'app', common_name: env.ACCESS_SERVICE_ID, sub: '' });
  assert.equal((await session(service)).status, 200);
  assert.equal((await session(service, '/sw.js')).status, 403);
  assert.equal((await session(await sign({ type: 'app', common_name: 'other.access', sub: '' }))).status, 401);
  const scoped = 'a'.repeat(32) + '.access';
  env.ACCESS_SERVICE_SCOPES = { [scoped]: { mailboxes: ['default'], scopes: ['read'] } };
  assert.equal((await session(service)).status, 401);
  assert.equal((await session(await sign({ type: 'app', common_name: scoped, sub: '' }))).status, 200);
  assert.equal((await session(await sign({ type: 'app', common_name: scoped, sub: 'unexpected' }))).status, 401);
});

test('Web Push sends an encrypted payload and drops expired subscriptions', async context => {
  const { notify } = await import('../../src/push.js');
  const vapid = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const client = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const publicKey = async pair => Buffer.from(await crypto.subtle.exportKey('raw', pair.publicKey)).toString('base64url');
  const keys = { p256dh: await publicKey(client), auth: Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64url') };
  const endpoint = 'https://fcm.googleapis.com/fcm/send/test';
  const deleted = [];
  let status = 201;
  const env = {
    ACCESS_OWNER: 'owner@example.com',
    VAPID_PUBLIC_KEY: await publicKey(vapid),
    VAPID_PRIVATE_KEY: (await crypto.subtle.exportKey('jwk', vapid.privateKey)).d,
    DB: {
      prepare: sql => ({ bind: destination => ({
        all: async () => ({ results: [{ endpoint: destination, keys: JSON.stringify(keys) }] }),
        run: async () => {
          assert.match(sql, /^DELETE/);
          deleted.push(destination);
        },
      }) }),
    },
  };
  const id = 'a'.repeat(64);
  const transport = context.mock.method(globalThis, 'fetch', async (destination, init) => {
    const request = new Request(destination, init);
    assert.equal(request.url, endpoint);
    assert.equal(request.method, 'POST');
    assert.equal(request.redirect, 'error');
    assert.match(request.headers.get('authorization'), /^vapid /i);
    assert.equal(request.headers.get('content-encoding'), 'aes128gcm');
    const encrypted = new Uint8Array(await request.arrayBuffer());
    assert.ok(encrypted.length > 100);
    assert.ok(!Buffer.from(encrypted).includes(id));
    return new Response(null, { status });
  });

  assert.equal(await notify(env, { id }, endpoint), 1);
  assert.equal(transport.mock.callCount(), 1);
  assert.deepEqual(deleted, []);
  status = 410;
  assert.equal(await notify(env, { id }, endpoint), 0);
  assert.deepEqual(deleted, [endpoint]);
});
