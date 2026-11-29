import PostalMime from 'postal-mime';
import { convert } from 'html-to-text';
import { linkReferences, mailReferences } from './conversations.js';
import { attachmentKey, prepareAttachments, toBase64 } from './attachments.js';

export const maxRawSize = 10 * 1024 * 1024;
export const emailPattern = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;

export async function readLimited(stream, limit) {
  if (!stream) throw new RangeError('Missing body');
  const reader = stream.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new RangeError('Body too large');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export async function digest(value) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', value)),
    byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function parseMail(raw) {
  return PostalMime.parse(raw, { attachmentEncoding: 'arraybuffer' });
}

export async function ingest(env, raw, from, to) {
  const id = await digest(raw);
  const existing = await env.DB.prepare('SELECT id FROM messages WHERE id = ?').bind(id).first();
  if (existing) return { id, created: false };

  const parsed = await parseMail(raw);
  const body = (parsed.text ?? convert(parsed.html ?? '', { wordwrap: false, selectors: [
    { selector: 'img', format: 'skip' },
  ] })).slice(0, 300_000);
  const internetId = mailReferences(parsed.messageId)[0] ?? null;
  const replyTo = [parsed.replyTo?.[0]?.address, parsed.from?.address, from]
    .find(address => emailPattern.test(address ?? '')) ?? null;
  const attachments = parsed.attachments.slice(0, 200).map(({ filename, content }, index) => ({
    index, name: (filename || 'attachment').slice(0, 240), size: content.byteLength,
  }));
  const subject = (parsed.subject ?? '').slice(0, 998);
  const preview = body.replace(/\s+/g, ' ').trim().slice(0, 180);
  const searchText = [from, parsed.from?.address, parsed.from?.name?.slice(0, 250), to, subject, preview].join(' ').toLowerCase();
  await env.MAIL.put(`raw/${id}`, raw);
  const references = mailReferences(parsed.references, parsed.inReplyTo, internetId);
  const [stored] = await env.DB.batch([env.DB.prepare(`
    INSERT INTO messages
      (id, direction, folder, sender, recipient, reply_to, internet_id, subject, body, preview, attachments, search_text, received_at)
    VALUES (?, 'received', 'inbox', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO NOTHING RETURNING id
  `).bind(id, from, to, replyTo, internetId, subject, body, preview,
    JSON.stringify(attachments), searchText, Date.now()), linkReferences(env.DB, id, ['local:' + id, ...references])]);
  return { id, created: stored.results.length === 1 };
}

export async function submit(env, id, { to, subject, text }, reply, files, draft) {
  const attachments = await prepareAttachments(files);
  const content = [to, subject, text, reply?.id ?? null];
  // Preserve pre-existing submission fingerprints for plain-text sends.
  if (draft) content.push({ draft });
  if (attachments.length) content.push(attachments.map(({ metadata, type, hash }) => [metadata.name, type, hash]));
  const fingerprint = await digest(new TextEncoder().encode(JSON.stringify(content)));
  const insert = await env.DB.prepare(`
    INSERT INTO submissions (id, fingerprint, state)
    SELECT ?, ?, 'pending' WHERE ? IS NULL OR EXISTS (SELECT 1 FROM drafts WHERE id = ? AND revision = ?)
    ON CONFLICT(id) DO NOTHING
  `).bind(id, fingerprint, draft?.id ?? null, draft?.id ?? null, draft?.revision ?? null).run();

  if (insert.meta.changes === 0) {
    const previous = await env.DB.prepare('SELECT * FROM submissions WHERE id = ?').bind(id).first();
    if (!previous && draft) return { error: 'draft_conflict', status: 409 };
    if (previous?.fingerprint !== fingerprint) return { error: 'idempotency_conflict', status: 409 };
    if (previous.state === 'accepted') return { id, providerId: previous.provider_id };
    return { error: 'send_unknown', status: 409 };
  }

  if (attachments.length) {
    const writes = await Promise.allSettled(attachments.map(({ bytes, metadata }) =>
      env.MAIL.put(attachmentKey(id, metadata.index), bytes)));
    if (writes.some(write => write.status === 'rejected')) {
      const keys = attachments.map(({ metadata }) => attachmentKey(id, metadata.index));
      await env.MAIL.delete(keys).catch(() => console.warn('Could not remove staged sent attachments'));
      await env.DB.prepare("DELETE FROM submissions WHERE id = ? AND state = 'pending'").bind(id).run();
      return { error: 'attachment_storage_failed', status: 503 };
    }
  }

  const originalReferences = reply ? await env.DB.prepare(
    'SELECT reference FROM thread_links WHERE message_id = ? ORDER BY rowid LIMIT 100',
  ).bind(reply.id).all() : null;
  const references = mailReferences(...(originalReferences?.results.map(row => row.reference) ?? []));
  let receipt;
  try {
    const headers = reply?.internet_id ? {
      'In-Reply-To': reply.internet_id,
      References: [...references.filter(value => value !== reply.internet_id), reply.internet_id].join(' ').slice(-1800)
        .replace(/^[^<]*/, ''),
    } : undefined;
    const payload = { from: env.MAILBOX_ADDRESS, to, subject, text, headers };
    if (attachments.length) payload.attachments = attachments.map(({ bytes, type, metadata }) => ({
      filename: metadata.name, type, disposition: 'attachment', content: toBase64(bytes),
    }));
    receipt = await env.EMAIL.send(payload);
  } catch {
    return { error: 'send_unknown', status: 502 };
  }

  const preview = text.replace(/\s+/g, ' ').trim().slice(0, 180);
  const searchText = [env.MAILBOX_ADDRESS, to, subject, preview].join(' ').toLowerCase();
  const providerId = receipt?.messageId ?? null;
  const sentReferences = mailReferences(providerId, providerId && ('<' + providerId + '>'));
  if (reply) sentReferences.push('local:' + reply.id);
  if (reply?.internet_id) sentReferences.push(reply.internet_id);
  const finalize = [
    env.DB.prepare(`
      INSERT INTO messages (id, direction, folder, sender, recipient, subject, body, preview, attachments, search_text, received_at, is_read)
      VALUES (?, 'sent', 'sent', ?, ?, ?, ?, ?, ?, ?, ?, 1)
    `).bind(id, env.MAILBOX_ADDRESS, to, subject, text, preview,
      JSON.stringify(attachments.map(({ metadata }) => metadata)), searchText, Date.now()),
    env.DB.prepare("UPDATE submissions SET state = 'accepted', provider_id = ? WHERE id = ?")
      .bind(providerId, id),
    linkReferences(env.DB, id, ['local:' + id, ...sentReferences]),
  ];
  if (draft) finalize.push(env.DB.prepare('DELETE FROM drafts WHERE id = ? AND revision = ?').bind(draft.id, draft.revision));
  await env.DB.batch(finalize);
  return { id, providerId };
}
