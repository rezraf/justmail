export const draftFields = 'id, recipient, subject, body, reply_to, revision, updated_at, mailbox_id, sender';

export function validRevision(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

export async function saveDraft(db, id, data) {
  const { recipient, subject, body, reply_to, revision, sender, mailboxId } = data;
  if (revision === 0) {
    return db.prepare(`
      INSERT INTO drafts (id, recipient, subject, body, reply_to, revision, updated_at, mailbox_id, sender)
      VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING ${draftFields}
    `).bind(id, recipient, subject, body, reply_to, Date.now(), mailboxId, sender).first();
  }
  return db.prepare(`
    UPDATE drafts SET recipient = ?, subject = ?, body = ?, reply_to = ?, sender = ?, revision = revision + 1, updated_at = ?, mailbox_id = ?
    WHERE id = ? AND revision = ? AND (mailbox_id = ? OR (reply_to IS NULL AND ? IS NULL)) RETURNING ${draftFields}
  `).bind(recipient, subject, body, reply_to, sender, Date.now(), mailboxId, id, revision, mailboxId, reply_to).first();
}
