import { mailboxIdPattern } from './mailboxes.js';

const attemptLimit = 6;
const encoder = new TextEncoder();

export function webhookList(value) {
  const list = typeof value === 'string' ? JSON.parse(value) : value ?? [];
  const ids = new Set();
  if (!Array.isArray(list) || list.length > 20) throw new Error('Invalid webhook list');
  return list.map(({ id, url: target, mailboxes }) => {
    const url = new URL(target);
    if (typeof id !== 'string' || !mailboxIdPattern.test(id) || ids.has(id) ||
        url.protocol !== 'https:' || url.username || url.password || url.hash ||
        !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(url.hostname) ||
        /(?:^|\.)(?:localhost|local|internal|home\.arpa)$/i.test(url.hostname) ||
        (mailboxes !== undefined && (!Array.isArray(mailboxes) || !mailboxes.length ||
          mailboxes.some(box => typeof box !== 'string' || !mailboxIdPattern.test(box))))) {
      throw new Error('Invalid webhook destination or mailbox filter');
    }
    ids.add(id);
    return { id, url: url.href, mailboxes };
  });
}

function configuredWebhooks(env) {
  try { return webhookList(env.WEBHOOKS); }
  catch {
    console.warn('Invalid webhook configuration');
    return [];
  }
}

export function enqueueWebhooks(env, id, mailboxId, at) {
  return configuredWebhooks(env)
    .filter(endpoint => !endpoint.mailboxes || endpoint.mailboxes.includes(mailboxId))
    .map(endpoint => env.DB.prepare(`
      INSERT INTO webhook_deliveries (id, endpoint_id, message_id, mailbox_id, received_at, next_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING
    `).bind(id + '.' + endpoint.id, endpoint.id, id, mailboxId, at, at, at));
}

async function signature(secret, timestamp, body) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const bytes = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(timestamp + '.' + body)));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

async function attemptDelivery(endpoint, secret, delivery, timestamp) {
  if (typeof secret !== 'string' || secret.length < 32) return { outcome: 'secret_missing', retry: true };
  const body = JSON.stringify({
    id: delivery.id, type: 'message.received', occurredAt: delivery.received_at,
    mailboxId: delivery.mailbox_id, messageId: delivery.message_id,
  });
  try {
    const response = await fetch(endpoint.url, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
      headers: {
        'Content-Type': 'application/json',
        'JustMail-Event-Id': delivery.id,
        'JustMail-Timestamp': String(timestamp),
        'JustMail-Signature': 'v1=' + await signature(secret, timestamp, body),
      },
      body,
    });
    await response.body?.cancel();
    return {
      outcome: response.ok ? 'accepted' : 'http_error',
      status: response.status,
      retry: response.status === 408 || response.status === 425 || response.status === 429 || response.status >= 500,
    };
  } catch {
    return { outcome: 'network_error', retry: true };
  }
}

export async function deliverWebhooks(env, now = Date.now()) {
  const endpoints = new Map(configuredWebhooks(env).map(endpoint => [endpoint.id, endpoint]));
  let secrets;
  try { secrets = JSON.parse(env.WEBHOOK_SECRETS ?? '{}'); } catch { secrets = {}; }
  await env.DB.prepare(`
    UPDATE webhook_deliveries SET status = 'failed', updated_at = ?, lease = NULL, leased_until = NULL
    WHERE status = 'pending' AND attempts >= ? AND leased_until <= ?
  `).bind(now, attemptLimit, now).run();
  const lease = crypto.randomUUID();
  const { results } = await env.DB.prepare(`
    UPDATE webhook_deliveries SET lease = ?, leased_until = ?, attempts = attempts + 1, updated_at = ?
    WHERE id IN (
      SELECT id FROM webhook_deliveries WHERE status = 'pending' AND next_at <= ?
        AND attempts < ? AND (lease IS NULL OR leased_until <= ?)
      ORDER BY next_at, id LIMIT 12
    ) RETURNING id, endpoint_id, message_id, mailbox_id, received_at, attempts
  `).bind(lease, now + 90_000, now, now, attemptLimit, now).all();

  for (let offset = 0; offset < results.length; offset += 4) {
    const outcomes = await Promise.allSettled(results.slice(offset, offset + 4).map(async delivery => {
      const endpoint = endpoints.get(delivery.endpoint_id);
      const outcome = endpoint
        ? await attemptDelivery(endpoint, secrets?.[endpoint.id], delivery, Math.floor(now / 1000))
        : { outcome: 'endpoint_removed', retry: false };
      const status = outcome.outcome === 'accepted' ? 'delivered'
        : outcome.retry && delivery.attempts < attemptLimit ? 'pending' : 'failed';
      const nextAt = now + (60_000 * 2 ** (delivery.attempts - 1));
      await env.DB.batch([
        env.DB.prepare(`
          INSERT INTO webhook_attempts (delivery_id, attempt, outcome, http_status, attempted_at)
          SELECT id, attempts, ?, ?, ? FROM webhook_deliveries WHERE id = ? AND lease = ?
        `).bind(outcome.outcome, outcome.status ?? null, now, delivery.id, lease),
        env.DB.prepare(`
          UPDATE webhook_deliveries SET status = ?, next_at = ?, updated_at = ?, lease = NULL, leased_until = NULL
          WHERE id = ? AND lease = ?
        `).bind(status, nextAt, now, delivery.id, lease),
      ]);
    }));
    if (outcomes.some(outcome => outcome.status === 'rejected')) console.warn('Could not record a webhook attempt');
  }
}
