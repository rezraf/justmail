import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { archiveFormat, maxBackupMimeSize, messageKeyPattern } from '../src/backup-format.js';
import { validArchiveRecord } from '../src/mail-backup.js';
import { digest, readLimited } from '../src/mail.js';
import { mailboxIdPattern } from '../src/mailboxes.js';

const usage = 'npm run mail:archive -- export|verify|restore DIRECTORY [--mailbox ID]';
const loopbacks = new Set(['localhost', '127.0.0.1', '[::1]']);

function connection() {
  let url;
  try { url = new URL(process.env.JUSTMAIL_URL); } catch { throw new Error('Set JUSTMAIL_URL to the deployment origin.'); }
  const local = url.protocol === 'http:' && loopbacks.has(url.hostname);
  if ((!local && url.protocol !== 'https:') || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('JUSTMAIL_URL must be an HTTPS origin or an HTTP loopback origin.');
  }
  const headers = {};
  if (local) headers.Origin = url.origin;
  else {
    const clientId = process.env.JUSTMAIL_ACCESS_CLIENT_ID;
    const secret = process.env.JUSTMAIL_ACCESS_CLIENT_SECRET;
    if (!clientId || !secret) throw new Error('Set JUSTMAIL_ACCESS_CLIENT_ID and JUSTMAIL_ACCESS_CLIENT_SECRET.');
    headers['CF-Access-Client-Id'] = clientId;
    headers['CF-Access-Client-Secret'] = secret;
  }
  return async (path, options = {}) => {
    let response;
    try {
      response = await fetch(new URL('/api/v1' + path, url), {
        ...options, headers, redirect: 'error', signal: AbortSignal.timeout(45_000),
      });
    } catch {
      throw new Error('Could not reach the JustMail archive API.');
    }
    if (!response.ok) {
      const detail = await response.json().catch(() => null);
      const code = typeof detail?.error === 'string' && /^[a-z_]+$/.test(detail.error) ? ' (' + detail.error + ')' : '';
      throw new Error('Archive API returned HTTP ' + response.status + code + '.');
    }
    return response;
  };
}

function recordFile(directory, id) {
  if (!messageKeyPattern.test(id)) throw new Error('Invalid message ID in the archive.');
  return join(directory, id + '.eml');
}

async function messageBytes(response) {
  return readLimited(response.body, maxBackupMimeSize);
}

async function exportMailbox(directory, mailbox) {
  const api = connection();
  await mkdir(directory, { mode: 0o700 });
  const records = [];
  let cursor;
  do {
    const query = new URLSearchParams({ mailbox });
    if (cursor) query.set('cursor', cursor);
    const { items, cursor: next } = await (await api('/backup/messages?' + query)).json();
    if (!Array.isArray(items) || (next !== null && (!messageKeyPattern.test(next) || next === cursor))) {
      throw new Error('The archive API returned an invalid page.');
    }
    for (const record of items) {
      const file = recordFile(directory, record.id);
      const bytes = await messageBytes(await api('/messages/' + record.id + '/raw'));
      const full = { ...record, checksum: await digest(bytes) };
      if (!validArchiveRecord(full)) throw new Error('Invalid archive metadata for message ' + record.id + '.');
      await writeFile(file, bytes, { mode: 0o600, flag: 'wx' });
      records.push(full);
    }
    cursor = next;
  } while (cursor);
  await writeFile(join(directory, 'manifest.json'), JSON.stringify({ format: archiveFormat, mailbox, messages: records }, null, 2) + '\n',
    { mode: 0o600, flag: 'wx' });
  console.log('Exported ' + records.length + ' messages.');
}

async function checkedFile(directory, record) {
  const file = recordFile(directory, record.id);
  const info = await stat(file);
  if (!info.isFile() || info.size === 0 || info.size > maxBackupMimeSize) throw new Error('Invalid EML size for ' + record.id + '.');
  const bytes = await readFile(file);
  if (bytes.length !== info.size || await digest(bytes) !== record.checksum) throw new Error('Checksum mismatch for ' + record.id + '.');
  return bytes;
}

async function readArchive(directory) {
  const file = join(directory, 'manifest.json');
  const details = await stat(file);
  if (!details.isFile() || details.size > 32 * 1024 * 1024) throw new Error('Invalid or oversized archive manifest.');
  const manifest = JSON.parse(await readFile(file, 'utf8'));
  if (manifest?.format !== archiveFormat || typeof manifest.mailbox !== 'string' ||
      !mailboxIdPattern.test(manifest.mailbox) || !Array.isArray(manifest.messages)) throw new Error('Invalid archive manifest.');
  const seen = new Set();
  for (const record of manifest.messages) {
    if (!validArchiveRecord(record) || seen.has(record.id)) throw new Error('Invalid or duplicate message in manifest.');
    seen.add(record.id);
    await checkedFile(directory, record);
  }
  return manifest;
}

async function restoreArchive(directory, manifest, selectedMailbox) {
  if (selectedMailbox && selectedMailbox !== manifest.mailbox) {
    throw new Error('Restore requires a target mailbox with the same ID as the archive.');
  }
  const api = connection();
  let restored = 0;
  let existing = 0;
  for (const record of manifest.messages) {
    const bytes = await checkedFile(directory, record);
    const upload = new FormData();
    upload.append('record', JSON.stringify(record));
    upload.append('message', new Blob([bytes], { type: 'message/rfc822' }), record.id + '.eml');
    const result = await (await api('/backup/restore?mailbox=' + encodeURIComponent(manifest.mailbox), {
      method: 'POST', body: upload,
    })).json();
    if (result.id !== record.id || typeof result.created !== 'boolean') throw new Error('Unexpected restore acknowledgement.');
    const stored = await messageBytes(await api('/messages/' + record.id + '/raw'));
    if (await digest(stored) !== record.checksum) throw new Error('Restored bytes did not match for ' + record.id + '.');
    if (result.created) restored++;
    else existing++;
  }
  console.log('Verified ' + restored + ' restored and ' + existing + ' existing messages.');
}

try {
  const { positionals: [mode, directory, ...extra], values } = parseArgs({
    allowPositionals: true, options: { mailbox: { type: 'string' }, help: { type: 'boolean' } },
  });
  if (values.help) console.log(usage);
  else {
    if (!['export', 'verify', 'restore'].includes(mode) || !directory || extra.length ||
        (values.mailbox && !mailboxIdPattern.test(values.mailbox))) throw new Error(usage);
    const path = resolve(directory);
    if (mode === 'export') await exportMailbox(path, values.mailbox ?? 'default');
    else {
      const manifest = await readArchive(path);
      if (mode === 'verify') console.log('Verified ' + manifest.messages.length + ' archive files.');
      else await restoreArchive(path, manifest, values.mailbox);
    }
  }
} catch (error) {
  console.error(error instanceof SyntaxError ? 'Invalid archive JSON.' : error.message);
  process.exitCode = 1;
}
