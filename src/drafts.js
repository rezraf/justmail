export const draftFields = 'id, recipient, subject, body, reply_to, revision, updated_at';

export function validRevision(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

export async function saveDraft(db, id, data) {
  const { recipient, subject, body, reply_to, revision } = data;
  if (revision === 0) {
    return db.prepare(`
      INSERT INTO drafts (id, recipient, subject, body, reply_to, revision, updated_at)
      VALUES (?, ?, ?, ?, ?, 1, ?) ON CONFLICT DO NOTHING RETURNING ${draftFields}
    `).bind(id, recipient, subject, body, reply_to, Date.now()).first();
  }
  return db.prepare(`
    UPDATE drafts SET recipient = ?, subject = ?, body = ?, reply_to = ?, revision = revision + 1, updated_at = ?
    WHERE id = ? AND revision = ? RETURNING ${draftFields}
  `).bind(recipient, subject, body, reply_to, Date.now(), id, revision).first();
}
