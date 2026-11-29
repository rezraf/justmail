import { mailboxes, messages } from './messages.js';

export const demoMode = true;
export const apiRoot = '';

const mailbox = new Map(messages.map(message => [message.id, message]));
const drafts = new Map();
const json = data => Response.json(data);
const error = (code, status = 404) => Response.json({ error: code }, { status });

function listing(rows, selected, query, folder) {
  return rows.filter(row => (selected === '*' || selected === row.mailbox_id)
    && (!folder || row.folder === folder)
    && [row.sender, row.recipient, row.subject, row.body].some(value => value?.toLowerCase().includes(query)))
    .sort((a, b) => (b.updated_at ?? b.received_at) - (a.updated_at ?? a.received_at));
}

export async function request(path, { method = 'GET', body, headers } = {}) {
  const url = new URL(path, location.origin);
  const [, resource, id, action] = url.pathname.split('/');
  const selected = url.searchParams.get('mailbox') ?? 'default';
  const query = (url.searchParams.get('q') ?? '').toLowerCase();
  if (resource === 'session') return json({ address: mailboxes[0].address, mailboxes });

  if (resource === 'messages') {
    if (!id) {
      const rows = [...mailbox.values()];
      const unread = listing(rows, selected, '', 'inbox').filter(row => !row.is_read).length;
      return json({ items: listing(rows, selected, query, url.searchParams.get('folder')), unread, cursor: null });
    }
    const message = mailbox.get(id);
    if (!message) return error('message_missing');
    if (action === 'thread') {
      return json({ items: [...mailbox.values()].filter(row => row.thread_id === message.thread_id) });
    }
    if (method === 'PATCH') {
      const change = JSON.parse(body);
      if (change.read !== undefined) message.is_read = Number(change.read);
      if (change.folder) message.folder = change.folder;
      return new Response(null, { status: 204 });
    }
    return json(message);
  }

  if (resource === 'drafts') {
    if (!id) {
      const items = listing([...drafts.values()], selected, query).map(draft => ({ ...draft, preview: draft.body.slice(0, 180) }));
      return json({ items, cursor: null });
    }
    const draft = drafts.get(id);
    if (method === 'PUT') {
      const data = JSON.parse(body);
      if (data.revision !== (draft?.revision ?? 0)) return error('draft_conflict', 409);
      const saved = { ...data, id, revision: data.revision + 1, updated_at: Date.now() };
      drafts.set(id, saved);
      return json(saved);
    }
    if (!draft) return error('draft_missing');
    if (method === 'DELETE') {
      drafts.delete(id);
      return new Response(null, { status: 204 });
    }
    return json(draft);
  }

  if (resource === 'send' && method === 'POST') {
    const data = JSON.parse(body);
    const sentId = headers['Idempotency-Key'].replaceAll('-', '').padStart(64, '0');
    const parent = mailbox.get(data.replyTo);
    mailbox.set(sentId, {
      id: sentId, mailbox_id: data.mailbox, direction: 'sent', folder: 'sent', is_read: 1,
      sender: data.from, recipient: data.to, subject: data.subject, body: data.text,
      preview: data.text.slice(0, 180), received_at: Date.now(), attachments: [],
      thread_id: parent?.thread_id ?? sentId,
    });
    drafts.delete(data.draftId);
    return json({ id: sentId });
  }

  return error('request_failed');
}
