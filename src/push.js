import { buildPushPayload } from '@block65/webcrypto-web-push';

const pushHosts = new Set(['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com']);
const pushSuffixes = ['.push.apple.com', '.notify.windows.com'];

export function validateSubscription(body) {
  if (typeof body?.endpoint !== 'string' || body.endpoint.length > 2048) return null;
  let url;
  try { url = new URL(body.endpoint); } catch { return null; }
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash) return null;
  if (!pushHosts.has(url.hostname) && !pushSuffixes.some(suffix => url.hostname.endsWith(suffix))) return null;
  const { p256dh, auth } = body.keys ?? {};
  if (typeof p256dh !== 'string' || typeof auth !== 'string' || !/^B[A-Za-z0-9_-]{86}$/.test(p256dh ?? '') || !/^[A-Za-z0-9_-]{22}$/.test(auth ?? '')) return null;
  return { endpoint: url.href, keys: { p256dh, auth } };
}

export function vapidConfig(env) {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY || !env.ACCESS_OWNER) return null;
  return { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY, subject: 'mailto:' + env.ACCESS_OWNER };
}

async function sendPush(env, subscription, data) {
  const vapid = vapidConfig(env);
  if (!vapid) return false;
  const payload = await buildPushPayload({ data: JSON.stringify(data), options: { ttl: 3600 } },
    { ...subscription, expirationTime: null }, vapid);
  const response = await fetch(subscription.endpoint, {
    ...payload, redirect: 'error', signal: AbortSignal.timeout(8000),
  });
  await response.body?.cancel();
  if (response.status === 404 || response.status === 410) {
    await env.DB.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').bind(subscription.endpoint).run();
  }
  return response.ok;
}

export async function notify(env, data, endpoint) {
  if (!vapidConfig(env)) return 0;
  const query = endpoint
    ? env.DB.prepare('SELECT * FROM push_subscriptions WHERE endpoint = ?').bind(endpoint)
    : env.DB.prepare('SELECT * FROM push_subscriptions ORDER BY rowid DESC LIMIT 20');
  const { results } = await query.all();
  let accepted = 0;
  for (let index = 0; index < results.length; index += 5) {
    const responses = await Promise.allSettled(results.slice(index, index + 5).map(row => {
      const subscription = validateSubscription({ endpoint: row.endpoint, keys: JSON.parse(row.keys) });
      return subscription ? sendPush(env, subscription, data) : false;
    }));
    accepted += responses.filter(response => response.status === 'fulfilled' && response.value).length;
  }
  return accepted;
}
