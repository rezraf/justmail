import { Hono } from 'hono';
import { authorize } from './auth.js';
import { htmlDocument, readerHeaders } from './html-reader.js';
import { archiveFields, emlFields, fetchEml, restoreMessage, validArchiveRecord, validThreadReference } from './mail-backup.js';
import { maxBackupMimeSize, messageKeyPattern } from './backup-format.js';
import { canSeeMailbox, permits } from './integration-access.js';
import { deliverWebhooks } from './webhooks.js';
import { configuredMailboxes, mailboxById, mailboxForAddress, senderAllowed } from './mailboxes.js';
import { smtpCredentials } from './smtp.js';
import { searchPhrase } from './conversations.js';
import { draftFields, saveDraft, validRevision } from './drafts.js';
import { attachmentKey, checkAttachments } from './attachments.js';
import { maxAttachmentBytes } from '../public/attachment-limits.js';
import { emailPattern, ingest, maxRawSize, parseMail, readLimited, submit } from './mail.js';
import { notify, validateSubscription, vapidConfig } from './push.js';

const folders = new Set(['inbox', 'sent', 'archive', 'trash']);
const messageId = /^(?:[a-f0-9]{64}|[a-f0-9-]{36})$/;
const sendKey = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const messageFields = ['to', 'subject', 'text', 'replyTo', 'draftId', 'draftRevision', 'mailbox', 'from'];
const listFields = 'id, direction, folder, sender, recipient, subject, preview, received_at, is_read, mailbox_id';
const assetPolicy = {
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; worker-src 'self'; frame-src 'self'; manifest-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
};

const error = (c, status, code) => c.json({ error: code }, status);
// Email subjects must be free of control characters.
// eslint-disable-next-line no-control-regex
const controlChars = /[\x00-\x1f\x7f]/;
const mime = request => request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();

async function jsonBody(c, callback, limit = 4096) {
  if (mime(c.req.raw) !== 'application/json') return error(c, 415, 'unsupported_type');
  let data;
  try {
    data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await readLimited(c.req.raw.body, limit)));
  } catch (cause) {
    return cause instanceof RangeError ? error(c, 413, 'too_large') : error(c, 400, 'invalid_body');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return error(c, 400, 'invalid_body');
  return callback(data);
}

async function sendBody(c, callback) {
  const type = mime(c.req.raw);
  if (type === 'application/json') {
    return jsonBody(c, data => {
      if (data.attachments !== undefined) return error(c, 400, 'invalid_attachment');
      return callback(data, []);
    }, 750_000);
  }
  if (type !== 'multipart/form-data') return error(c, 415, 'unsupported_type');
  let form;
  try {
    const bytes = await readLimited(c.req.raw.body, maxAttachmentBytes + 1_000_000);
    form = await new Response(bytes, { headers: { 'Content-Type': c.req.header('Content-Type') } }).formData();
  } catch (cause) {
    return cause instanceof RangeError ? error(c, 413, 'attachment_limit') : error(c, 400, 'invalid_body');
  }

  if ([...form.keys()].some(field => field !== 'attachments' && !messageFields.includes(field)) ||
      messageFields.some(field => form.getAll(field).length > 1)) return error(c, 400, 'invalid_body');
  const fields = Object.fromEntries(messageFields.map(field => [field, form.get(field)]));
  const files = form.getAll('attachments');
  const issue = checkAttachments(files);
  return issue ? error(c, issue.status, issue.error) : callback(fields, files);
}

function download(body, name) {
  const encoded = encodeURIComponent(name.toWellFormed()).replace(/['()*]/g, char => '%' + char.charCodeAt(0).toString(16));
  return new Response(body, { headers: {
    'Content-Type': 'application/octet-stream',
    'Content-Disposition': "attachment; filename*=UTF-8''" + encoded,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': 'default-src \'none\'; sandbox',
    'Cache-Control': 'private, no-store',
  } });
}

async function store(env, ctx, raw, from, to, mailboxId, aliases) {
  const result = await ingest(env, raw, from, to, mailboxId, aliases);
  if (result.created && vapidConfig(env)) {
    ctx.waitUntil(notify(env, { id: result.id }).catch(() => console.warn('Web Push dispatch failed')));
  }
  return result;
}

export function createApp(authenticate = authorize) {
  const app = new Hono();
  app.use('*', async (c, next) => {
    for (const [name, value] of Object.entries(assetPolicy)) c.header(name, value);
    const who = await authenticate(c.req.raw, c.env);
    if (!who) return error(c, 401, 'authentication_required');
    const api = c.req.path.startsWith('/api/v1/');
    if (who.service && !api) return error(c, 403, 'owner_required');
    if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) {
      const origin = c.req.header('Origin');
      if (origin !== new URL(c.req.url).origin && (origin || !who.service)) return error(c, 403, 'origin_required');
    }
    c.set('identity', who);
    await next();
  });

  const api = app.basePath('/api/v1');
  api.get('/session', c => {
    const identity = c.get('identity');
    const boxes = configuredMailboxes(c.env).filter(box => canSeeMailbox(identity, box.id));
    return c.json({
      address: boxes[0]?.address ?? null,
      ...(c.env.MAILBOXES || identity.grant ? { mailboxes: boxes } : {}),
      pushKey: identity.email && vapidConfig(c.env) ? c.env.VAPID_PUBLIC_KEY : null,
    });
  });

  api.get('/diagnostics', async c => {
    if (!c.get('identity').email) return error(c, 403, 'owner_required');
    const [database, storage] = await Promise.allSettled([
      Promise.resolve().then(() => c.env.DB.prepare('SELECT id FROM messages LIMIT 1').first()),
      Promise.resolve().then(() => c.env.MAIL.list({ prefix: 'raw/', limit: 1 })),
    ]);
    return c.json({
      database: database.status === 'fulfilled',
      storage: storage.status === 'fulfilled',
      sender: configuredMailboxes(c.env).every(box => box.mode === 'cloudflare'
        ? typeof c.env.EMAIL?.send === 'function'
        : Boolean(smtpCredentials(c.env, box.id))),
      push: Boolean(vapidConfig(c.env)),
    });
  });

  api.get('/messages', async c => {
    const folder = c.req.query('folder') ?? 'inbox';
    const selection = c.req.query('mailbox');
    const configured = configuredMailboxes(c.env);
    const requested = selection === '*' ? configured : configured.filter(box => box.id === (selection ?? 'default'));
    if (!requested.length) return error(c, 400, 'mailbox_missing');
    const ids = requested.filter(box => permits(c.get('identity'), 'read', box.id)).map(box => box.id);
    if (!ids.length) return error(c, 403, 'scope_required');
    const mailboxFilter = ids.length === 1 ? 'mailbox_id = ?' : 'mailbox_id IN (SELECT value FROM json_each(?))';
    const mailboxBinding = ids.length === 1 ? ids[0] : JSON.stringify(ids);
    const q = (c.req.query('q') ?? '').trim().toLowerCase();
    const cursor = c.req.query('cursor');
    const [time, id, rest] = cursor?.split('.') ?? [];
    if (!folders.has(folder) || q.length > 200 ||
        (cursor !== undefined && (!/^\d{1,15}$/.test(time) || !messageId.test(id) || rest !== undefined))) {
      return error(c, 400, 'invalid_query');
    }
    const select = c.env.DB.prepare(`
      SELECT ${listFields} FROM messages WHERE ${mailboxFilter} AND folder = ?
      AND (? = '' OR instr(search_text, ?) > 0 OR rowid IN (
        SELECT rowid FROM message_search WHERE message_search MATCH ?
      ))
      AND (? IS NULL OR (received_at, id) < (?, ?))
      ORDER BY received_at DESC, id DESC LIMIT 41
    `).bind(mailboxBinding, folder, q, q, searchPhrase(q), time ?? null, time ? Number(time) : null, id ?? null);
    const [page, counts] = await c.env.DB.batch([
      select, c.env.DB.prepare(`SELECT count(*) AS unread FROM messages WHERE ${mailboxFilter} AND folder = 'inbox' AND is_read = 0`).bind(mailboxBinding),
    ]);
    const items = page.results.slice(0, 40);
    const last = items.at(-1);
    return c.json({ items, cursor: page.results.length > 40 ? `${last.received_at}.${last.id}` : null, unread: counts.results[0].unread });
  });

  api.get('/messages/:id/thread', async c => {
    const id = c.req.param('id');
    const seed = await c.env.DB.prepare('SELECT mailbox_id FROM messages WHERE id = ?').bind(id).first();
    if (!seed || !permits(c.get('identity'), 'read', seed.mailbox_id)) return error(c, 404, 'message_missing');
    const { results } = await c.env.DB.prepare(`
      WITH RECURSIVE thread(id) AS (
        VALUES (?)
        UNION
        SELECT target.message_id FROM thread
        JOIN thread_links source ON source.message_id = thread.id
        JOIN thread_links target ON target.reference = source.reference
        JOIN messages candidate ON candidate.id = target.message_id
        WHERE candidate.mailbox_id = ?
        LIMIT 250
      )
      SELECT ${listFields} FROM messages WHERE id IN (SELECT id FROM thread)
      ORDER BY received_at, id
    `).bind(id, seed.mailbox_id).all();
    return results.length ? c.json({ items: results }) : error(c, 404, 'message_missing');
  });

  api.use('/drafts', async (c, next) => {
    if (!c.get('identity').email) return error(c, 403, 'owner_required');
    await next();
  });
  api.use('/drafts/*', async (c, next) => {
    if (!c.get('identity').email) return error(c, 403, 'owner_required');
    await next();
  });
  api.get('/drafts', async c => {
    const selection = c.req.query('mailbox');
    const boxes = selection === '*' ? configuredMailboxes(c.env) : [mailboxById(c.env, selection)].filter(Boolean);
    if (!boxes.length) return error(c, 400, 'mailbox_missing');
    const cursor = c.req.query('cursor');
    const [time, id, rest] = cursor?.split('.') ?? [];
    if (cursor !== undefined && (!/^\d{1,15}$/.test(time) || !sendKey.test(id) || rest !== undefined)) {
      return error(c, 400, 'invalid_query');
    }
    const q = (c.req.query('q') ?? '').trim().toLowerCase();
    if (q.length > 200) return error(c, 400, 'invalid_query');
    const { results } = await c.env.DB.prepare(`
      SELECT id, mailbox_id, recipient, subject, substr(body, 1, 180) AS preview, revision, updated_at FROM drafts
      WHERE mailbox_id IN (SELECT value FROM json_each(?)) AND (? IS NULL OR (updated_at, id) < (?, ?))
        AND (? = '' OR instr(lower(recipient || ' ' || subject || ' ' || body), ?) > 0)
      ORDER BY updated_at DESC, id DESC LIMIT 41
    `).bind(JSON.stringify(boxes.map(box => box.id)), time ?? null, time ? Number(time) : null, id ?? null, q, q).all();
    const items = results.slice(0, 40);
    const last = items.at(-1);
    return c.json({ items, cursor: results.length > 40 ? `${last.updated_at}.${last.id}` : null });
  });
  api.get('/drafts/:id', async c => {
    const row = await c.env.DB.prepare(`SELECT ${draftFields} FROM drafts WHERE id = ?`).bind(c.req.param('id')).first();
    return row ? c.json(row) : error(c, 404, 'draft_missing');
  });
  api.put('/drafts/:id', c => jsonBody(c, async data => {
    const id = c.req.param('id');
    const { recipient, subject, body, revision, reply_to = null, sender = null } = data;
    const mailbox = mailboxById(c.env, data.mailbox_id);
    if (!mailbox) return error(c, 400, 'mailbox_missing');
    if (sender !== null && (typeof sender !== 'string' || !senderAllowed(mailbox, sender))) return error(c, 400, 'invalid_sender');
    if (!sendKey.test(id) || !validRevision(revision) || typeof recipient !== 'string' || recipient.length > 254 ||
        typeof subject !== 'string' || subject.length > 240 || typeof body !== 'string' || body.length > 100_000 ||
        (reply_to !== null && (typeof reply_to !== 'string' || !/^[a-f0-9]{64}$/.test(reply_to)))) {
      return error(c, 400, 'invalid_body');
    }
    if (reply_to && !await c.env.DB.prepare("SELECT id FROM messages WHERE id = ? AND mailbox_id = ? AND direction = 'received'").bind(reply_to, mailbox.id).first()) {
      return error(c, 404, 'message_missing');
    }
    const draft = await saveDraft(c.env.DB, id, { recipient, subject, body, revision, reply_to, sender, mailboxId: mailbox.id });
    return draft ? c.json(draft) : error(c, 409, 'draft_conflict');
  }, 750_000));
  api.delete('/drafts/:id', async c => {
    const revision = Number(c.req.query('revision'));
    if (!validRevision(revision) || revision < 1) return error(c, 400, 'invalid_query');
    const result = await c.env.DB.prepare('DELETE FROM drafts WHERE id = ? AND revision = ?')
      .bind(c.req.param('id'), revision).run();
    return result.meta.changes ? c.body(null, 204) : error(c, 409, 'draft_conflict');
  });

  api.get('/messages/:id', async c => {
    const row = await c.env.DB.prepare(`
      SELECT ${listFields}, body, reply_to, attachments FROM messages WHERE id = ?
    `).bind(c.req.param('id')).first();
    return row && permits(c.get('identity'), 'read', row.mailbox_id)
      ? c.json({ ...row, attachments: JSON.parse(row.attachments) }) : error(c, 404, 'message_missing');
  });

  api.patch('/messages/:id', c => jsonBody(c, async ({ folder, read }) => {
    if ((folder === undefined && read === undefined) || (folder !== undefined && !folders.has(folder)) ||
        (read !== undefined && typeof read !== 'boolean')) return error(c, 400, 'invalid_body');

    const id = c.req.param('id');
    const row = await c.env.DB.prepare('SELECT direction, mailbox_id FROM messages WHERE id = ?').bind(id).first();
    if (!row || !permits(c.get('identity'), 'manage', row.mailbox_id)) return error(c, 404, 'message_missing');
    if ((folder === 'sent' && row.direction !== 'sent') || (folder === 'inbox' && row.direction !== 'received')) {
      return error(c, 400, 'invalid_folder');
    }
    await c.env.DB.prepare('UPDATE messages SET folder = coalesce(?, folder), is_read = coalesce(?, is_read) WHERE id = ?')
      .bind(folder ?? null, read === undefined ? null : Number(read), id).run();
    return c.body(null, 204);
  }));

  api.get('/messages/:id/html', async c => {
    const id = c.req.param('id');
    const row = await c.env.DB.prepare("SELECT mailbox_id, restored_eml FROM messages WHERE id = ? AND direction = 'received'").bind(id).first();
    if (!row || !permits(c.get('identity'), 'read', row.mailbox_id)) return error(c, 404, 'message_missing');
    const object = await c.env.MAIL.get(row.restored_eml ?? 'raw/' + id);
    if (!object) return error(c, 404, 'message_missing');
    const parsed = await parseMail(await object.arrayBuffer());
    const images = c.req.query('images') === '1';
    return c.html(htmlDocument(parsed, { images, origin: new URL(c.req.url).origin }), 200, readerHeaders(images));
  });

  api.get('/messages/:id/raw', async c => {
    const id = c.req.param('id');
    if (!messageKeyPattern.test(id)) return error(c, 404, 'message_missing');
    const row = await c.env.DB.prepare(`SELECT ${emlFields} FROM messages WHERE id = ?`).bind(id).first();
    const identity = c.get('identity');
    if (!row || !['read', 'backup'].some(scope => permits(identity, scope, row.mailbox_id))) {
      return error(c, 404, 'message_missing');
    }
    const message = await fetchEml(c.env, row);
    return message ? download(message.bytes, id + '.eml') : error(c, 404, 'message_missing');
  });

  api.get('/messages/:id/attachments/:index', async c => {
    const { id, index } = c.req.param();
    if (!/^\d{1,4}$/.test(index) || !messageId.test(id)) return error(c, 404, 'attachment_missing');
    const row = await c.env.DB.prepare('SELECT direction, attachments, mailbox_id, restored_eml FROM messages WHERE id = ?').bind(id).first();
    if (!row || !permits(c.get('identity'), 'read', row.mailbox_id)) return error(c, 404, 'attachment_missing');
    if (row.direction === 'sent' && !row.restored_eml) {
      const part = JSON.parse(row.attachments)[Number(index)];
      const object = part && await c.env.MAIL.get(attachmentKey(id, part.index));
      return object ? download(object.body, part.name) : error(c, 404, 'attachment_missing');
    }
    const object = await c.env.MAIL.get(row.restored_eml ?? 'raw/' + id);
    if (!object) return error(c, 404, 'attachment_missing');
    const parsed = await parseMail(await object.arrayBuffer());
    const part = parsed.attachments[Number(index)];
    return part ? download(part.content, (part.filename || 'attachment').slice(0, 240)) : error(c, 404, 'attachment_missing');
  });

  api.get('/connectors/imap', async c => {
    if (!c.get('identity').email) return error(c, 403, 'owner_required');
    const mailbox = mailboxById(c.env, c.req.query('mailbox'));
    if (!mailbox || mailbox.mode !== 'imap-smtp') return error(c, 404, 'mailbox_missing');
    const row = await c.env.DB.prepare('SELECT state, imported, existing, remaining, checked_at FROM imap_status WHERE mailbox_id = ?')
      .bind(mailbox.id).first();
    return c.json({ status: row ?? null });
  });
  api.post('/connectors/imap', c => jsonBody(c, async ({ mailbox: id, state, imported, existing, remaining }) => {
    const mailbox = typeof id === 'string' && mailboxById(c.env, id);
    if (!mailbox || mailbox.mode !== 'imap-smtp') return error(c, 404, 'mailbox_missing');
    if (!permits(c.get('identity'), 'sync', mailbox.id)) return error(c, 403, 'scope_required');
    if (!['completed', 'failed'].includes(state) || ![imported, existing, remaining].every(validRevision)) {
      return error(c, 400, 'invalid_body');
    }
    await c.env.DB.prepare(`
      INSERT INTO imap_status (mailbox_id, state, imported, existing, remaining, checked_at)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(mailbox_id) DO UPDATE SET
        state = excluded.state, imported = excluded.imported, existing = excluded.existing,
        remaining = excluded.remaining, checked_at = excluded.checked_at
    `).bind(id, state, imported, existing, remaining, Date.now()).run();
    return c.body(null, 204);
  }));

  api.post('/import', async c => {
    if (mime(c.req.raw) !== 'message/rfc822') return error(c, 415, 'unsupported_type');
    const from = c.req.header('X-Envelope-From');
    if (!emailPattern.test(from ?? '')) return error(c, 400, 'invalid_address');
    const mailbox = mailboxById(c.env, c.req.header('X-Mailbox'));
    if (!mailbox) return error(c, 400, 'mailbox_missing');
    if (!permits(c.get('identity'), 'import', mailbox.id)) return error(c, 403, 'scope_required');
    const recipient = (c.req.header('X-Envelope-To') ?? mailbox.address).toLowerCase();
    if (mailboxForAddress(c.env, recipient)?.id !== mailbox.id) return error(c, 400, 'invalid_address');
    let raw;
    try { raw = await readLimited(c.req.raw.body, maxRawSize); }
    catch (cause) { if (cause instanceof RangeError) return error(c, 413, 'too_large'); throw cause; }
    if (!raw.byteLength) return error(c, 400, 'invalid_body');
    const aliases = mailbox.mode === 'imap-smtp' && !c.req.header('X-Envelope-To') ? mailbox.aliases : undefined;
    const result = await store(c.env, c.executionCtx, raw, from, recipient, mailbox.id, aliases);
    return c.json(result, result.created ? 201 : 200);
  });

  api.post('/send', c => {
    const key = c.req.header('Idempotency-Key');
    if (!sendKey.test(key ?? '')) return error(c, 400, 'idempotency_required');
    return sendBody(c, async ({ to, subject, text, replyTo, draftId, draftRevision, mailbox: requestedMailbox, from }, files) => {
      if (typeof to !== 'string' || !emailPattern.test(to.trim()) || typeof subject !== 'string' ||
          subject.length > 240 || controlChars.test(subject) || typeof text !== 'string' ||
          !text.trim() || text.length > 100_000 || (replyTo != null && (typeof replyTo !== 'string' || !/^[a-f0-9]{64}$/.test(replyTo)))) {
        return error(c, 400, 'invalid_message');
      }
      const reply = replyTo ? await c.env.DB.prepare(
        "SELECT id, internet_id, mailbox_id, recipient FROM messages WHERE id = ? AND direction = 'received'",
      ).bind(replyTo).first() : null;
      if (replyTo && (!reply || !permits(c.get('identity'), 'send', reply.mailbox_id))) return error(c, 404, 'message_missing');
      const mailbox = mailboxById(c.env, requestedMailbox ?? reply?.mailbox_id);
      if (!mailbox || (reply && reply.mailbox_id !== mailbox.id)) return error(c, 400, 'mailbox_missing');
      if (!permits(c.get('identity'), 'send', mailbox.id)) return error(c, 403, 'scope_required');
      const defaultSender = reply && senderAllowed(mailbox, reply.recipient.toLowerCase())
        ? reply.recipient.toLowerCase() : mailbox.address;
      const sender = typeof from === 'string' ? from.toLowerCase() : defaultSender;
      if ((from != null && typeof from !== 'string') || !senderAllowed(mailbox, sender)) return error(c, 400, 'invalid_sender');
      const smtp = mailbox.mode === 'imap-smtp' ? smtpCredentials(c.env, mailbox.id) : null;
      if (mailbox.mode === 'imap-smtp' && !smtp) return error(c, 503, 'smtp_unconfigured');
      let draft;
      if (draftId != null || draftRevision != null) {
        const revision = Number(draftRevision);
        if (!c.get('identity').email || typeof draftId !== 'string' || key.toLowerCase() !== draftId ||
            !['number', 'string'].includes(typeof draftRevision) || !validRevision(revision) || revision < 1) return error(c, 400, 'invalid_body');
        draft = { id: draftId, revision, mailboxId: mailbox.id };
      }
      const result = await submit(c.env, key.toLowerCase(), { to: to.trim(), subject, text, sender, mailboxId: mailbox.id, smtp }, reply, files, draft);
      return result.error ? error(c, result.status, result.error) : c.json(result, 202);
    });
  });

  api.get('/backup/messages', async c => {
    const mailbox = mailboxById(c.env, c.req.query('mailbox'));
    if (!mailbox) return error(c, 404, 'mailbox_missing');
    if (!permits(c.get('identity'), 'backup', mailbox.id)) return error(c, 403, 'scope_required');
    const cursor = c.req.query('cursor');
    if (cursor !== undefined && !messageKeyPattern.test(cursor)) return error(c, 400, 'invalid_query');
    const { results } = await c.env.DB.prepare(`
      SELECT ${archiveFields}, (
        SELECT json_group_array(reference) FROM thread_links WHERE message_id = messages.id
      ) AS thread_refs FROM messages WHERE mailbox_id = ? AND id > ? ORDER BY id LIMIT 41
    `).bind(mailbox.id, cursor ?? '').all();
    const items = results.slice(0, 40).map(row => ({ ...row, thread_refs: JSON.parse(row.thread_refs).filter(validThreadReference) }));
    return c.json({ items, cursor: results.length > 40 ? items.at(-1).id : null });
  });

  api.post('/backup/restore', async c => {
    const mailbox = mailboxById(c.env, c.req.query('mailbox'));
    if (!mailbox) return error(c, 404, 'mailbox_missing');
    if (!permits(c.get('identity'), 'restore', mailbox.id)) return error(c, 403, 'scope_required');
    if (mime(c.req.raw) !== 'multipart/form-data') return error(c, 415, 'unsupported_type');
    let form;
    try {
      const upload = await readLimited(c.req.raw.body, maxBackupMimeSize + 128_000);
      form = await new Response(upload, { headers: { 'Content-Type': c.req.header('Content-Type') } }).formData();
    } catch (cause) {
      return cause instanceof RangeError ? error(c, 413, 'too_large') : error(c, 400, 'invalid_body');
    }
    const file = form.get('message');
    let record;
    try { record = JSON.parse(form.get('record')); } catch { return error(c, 400, 'invalid_body'); }
    if (!(file instanceof File) || !validArchiveRecord(record) ||
        form.getAll('record').length !== 1 || form.getAll('message').length !== 1) return error(c, 400, 'invalid_body');
    if (file.size > maxBackupMimeSize) return error(c, 413, 'too_large');
    const result = await restoreMessage(c.env, record, mailbox.id, new Uint8Array(await file.arrayBuffer()));
    if (result.error) return error(c, result.status, result.error);
    return c.json(result, result.created ? 201 : 200);
  });

  api.get('/webhooks/deliveries', async c => {
    if (!c.get('identity').email) return error(c, 403, 'owner_required');
    const { results } = await c.env.DB.prepare(`
      SELECT id, endpoint_id, mailbox_id, message_id, status, attempts, updated_at
      FROM webhook_deliveries ORDER BY updated_at DESC, id DESC LIMIT 40
    `).all();
    return c.json({ items: results });
  });

  api.get('/webhooks/deliveries/:id', async c => {
    if (!c.get('identity').email) return error(c, 403, 'owner_required');
    const id = c.req.param('id');
    const [delivery, attempts] = await c.env.DB.batch([
      c.env.DB.prepare(`
        SELECT id, endpoint_id, mailbox_id, message_id, status, attempts, updated_at, next_at
        FROM webhook_deliveries WHERE id = ?
      `).bind(id),
      c.env.DB.prepare(`
        SELECT attempt, outcome, http_status, attempted_at
        FROM webhook_attempts WHERE delivery_id = ? ORDER BY attempt
      `).bind(id),
    ]);
    return delivery.results.length ? c.json({ delivery: delivery.results[0], attempts: attempts.results })
      : error(c, 404, 'not_found');
  });

  api.post('/push/:action', c => jsonBody(c, async body => {
    if (!c.get('identity').email) return error(c, 403, 'owner_required');
    if (!vapidConfig(c.env)) return error(c, 503, 'push_unconfigured');
    const subscription = validateSubscription(body);
    if (!subscription) return error(c, 400, 'invalid_subscription');
    const { endpoint, keys } = subscription;
    switch (c.req.param('action')) {
      case 'subscribe':
        await c.env.DB.batch([
          c.env.DB.prepare('INSERT OR REPLACE INTO push_subscriptions (endpoint, keys) VALUES (?, ?)').bind(endpoint, JSON.stringify(keys)),
          c.env.DB.prepare('DELETE FROM push_subscriptions WHERE rowid NOT IN (SELECT rowid FROM push_subscriptions ORDER BY rowid DESC LIMIT 20)'),
        ]);
        return c.body(null, 204);
      case 'unsubscribe':
        await c.env.DB.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').bind(endpoint).run();
        return c.body(null, 204);
      case 'test':
        return (await notify(c.env, { test: true }, endpoint)) ? c.body(null, 204) : error(c, 502, 'push_rejected');
      default:
        return error(c, 404, 'not_found');
    }
  }));

  app.get('*', c => c.req.path.startsWith('/api/')
    ? error(c, 404, 'not_found') : c.env.ASSETS.fetch(c.req.raw));
  app.notFound(c => error(c, 404, 'not_found'));
  app.onError((_cause, c) => {
    console.error('Mailbox request failed', c.req.method);
    return error(c, 500, 'internal_error');
  });
  return app;
}

const app = createApp();

export default {
  fetch: app.fetch,
  scheduled(_controller, env, ctx) {
    ctx.waitUntil(deliverWebhooks(env));
  },
  async email(message, env, ctx) {
    const mailbox = mailboxForAddress(env, message.to);
    if (!mailbox || mailbox.mode !== 'cloudflare') {
      message.setReject('Mailbox not found');
      return;
    }
    if (message.rawSize > maxRawSize) {
      message.setReject('Message exceeds the 10 MiB mailbox limit');
      return;
    }
    await store(env, ctx, await readLimited(message.raw, maxRawSize), message.from, message.to.toLowerCase(), mailbox.id);
  },
};
