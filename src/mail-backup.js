import { Buffer } from 'node:buffer';
import MailComposer from 'nodemailer/lib/mail-composer/index.js';
import { attachmentKey } from './attachments.js';
import { mailReferences } from './conversations.js';
import { checksumPattern, maxBackupMimeSize, messageKeyPattern } from './backup-format.js';
import { digest, ingestId, maxRawSize, parseMail, storedText } from './mail.js';
import { emailPattern } from './mailboxes.js';

export const archiveFields = 'id, direction, folder, sender, recipient, received_at, is_read';
export const emlFields = archiveFields + ', mailbox_id, subject, body, attachments, internet_id, restored_eml';

export function validArchiveRecord(record) {
  if (!record || typeof record.id !== 'string' || !messageKeyPattern.test(record.id) ||
      typeof record.checksum !== 'string' || !checksumPattern.test(record.checksum) ||
      !['received', 'sent'].includes(record.direction) ||
      (record.direction === 'received') !== checksumPattern.test(record.id) ||
      ![record.direction === 'received' ? 'inbox' : 'sent', 'archive', 'trash'].includes(record.folder) ||
      typeof record.sender !== 'string' || record.sender.length > 254 ||
      typeof record.recipient !== 'string' || !emailPattern.test(record.recipient) || record.recipient.length > 254 ||
      !Number.isSafeInteger(record.received_at) || record.received_at < 0 || record.received_at > 8.64e15 ||
      ![0, 1].includes(record.is_read) || !Array.isArray(record.thread_refs) || record.thread_refs.length > 101) return false;
  if (record.direction === 'sent' && !emailPattern.test(record.sender)) return false;
  if (record.sender.split('').some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) return false;
  return record.thread_refs.every(validThreadReference);
}

export function validThreadReference(reference) {
  return typeof reference === 'string' && (reference.startsWith('local:')
    ? messageKeyPattern.test(reference.slice(6))
    : mailReferences(reference)[0] === reference);
}

export async function fetchEml(env, message) {
  if (message.restored_eml || message.direction === 'received') {
    const object = await env.MAIL.get(message.restored_eml ?? 'raw/' + message.id);
    return object ? { bytes: object.body } : null;
  }
  const metadata = JSON.parse(message.attachments);
  const attachments = await Promise.all(metadata.map(async part => {
    const object = await env.MAIL.get(attachmentKey(message.id, part.index));
    if (!object) throw new Error('Sent attachment missing');
    return { filename: part.name, content: Buffer.from(await object.arrayBuffer()) };
  }));
  if (!emailPattern.test(message.sender) || !emailPattern.test(message.recipient)) throw new Error('Invalid stored mail address');
  const composer = new MailComposer({
    from: { name: '', address: message.sender }, to: { name: '', address: message.recipient },
    subject: message.subject, text: message.body, attachments,
    date: new Date(message.received_at),
    messageId: message.internet_id ?? '<' + message.id + '@' + message.sender.split('@').at(-1) + '>',
    baseBoundary: message.id,
    disableFileAccess: true, disableUrlAccess: true,
  });
  return { bytes: new Uint8Array(await composer.compile().build()) };
}

export async function digestEml(mail) {
  if (!mail) return null;
  return digest(await new Response(mail.bytes).arrayBuffer());
}

export async function restoreMessage(env, record, mailboxId, raw) {
  if (raw.byteLength === 0 || raw.byteLength > (record.direction === 'received' ? maxRawSize : maxBackupMimeSize) ||
      await digest(raw) !== record.checksum ||
      (record.direction === 'received' && await ingestId(raw, mailboxId) !== record.id)) {
    return { error: 'archive_checksum', status: 400 };
  }
  const existing = async () => {
    const message = await env.DB.prepare(`SELECT ${emlFields} FROM messages WHERE id = ?`).bind(record.id).first();
    if (!message) return null;
    return message.mailbox_id === mailboxId && message.direction === record.direction &&
      await digestEml(await fetchEml(env, message)) === record.checksum
      ? { id: record.id, created: false }
      : { error: 'archive_conflict', status: 409 };
  };
  const previous = await existing();
  if (previous) return previous;

  const parsed = await parseMail(raw);
  const subject = (parsed.subject ?? '').slice(0, 998);
  const body = storedText(parsed);
  const preview = body.replace(/\s+/g, ' ').trim().slice(0, 180);
  const replyTo = record.direction === 'received'
    ? [parsed.replyTo?.[0]?.address, parsed.from?.address, record.sender].find(value => emailPattern.test(value ?? '')) ?? null
    : null;
  const internetId = mailReferences(parsed.messageId)[0] ?? null;
  const attachments = parsed.attachments.slice(0, 200).map(({ filename, content }, index) => ({
    index, name: (filename || 'attachment').slice(0, 240), size: content.byteLength,
  }));
  const archiveKey = 'archive/' + record.id + '/' + record.checksum + '.eml';
  await env.MAIL.put(archiveKey, raw);
  const [added] = await env.DB.batch([
    env.DB.prepare(`
      INSERT INTO messages (id, direction, folder, sender, recipient, reply_to, internet_id, subject,
        body, preview, search_text, attachments, received_at, is_read, mailbox_id, restored_eml)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING id
    `).bind(record.id, record.direction, record.folder, record.sender, record.recipient, replyTo,
      internetId, subject, body, preview, [record.sender, record.recipient, subject, preview].join(' ').toLowerCase(),
      JSON.stringify(attachments), record.received_at, record.is_read, mailboxId, archiveKey),
    env.DB.prepare(`
      INSERT INTO thread_links (message_id, reference)
      SELECT messages.id, value FROM messages CROSS JOIN json_each(?)
      WHERE messages.id = ? AND restored_eml = ? ON CONFLICT DO NOTHING
    `).bind(JSON.stringify([...new Set(['local:' + record.id, ...record.thread_refs])]), record.id, archiveKey),
  ]);
  if (added.results.length) return { id: record.id, created: true };
  return (await existing()) ?? { error: 'archive_conflict', status: 409 };
}
