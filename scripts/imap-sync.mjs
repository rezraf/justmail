import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rmdir, unlink, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { ImapFlow } from 'imapflow';
import { maxRawSize } from '../src/mail.js';
import { emailPattern, mailboxIdPattern } from '../src/mailboxes.js';

const maxUid = 4_294_967_295;
const loopbackHosts = new Set(['localhost', '127.0.0.1', '[::1]']);

class SyncError extends Error {}

function configuration() {
  let options;
  try {
    ({ values: options } = parseArgs({ options: {
      limit: { type: 'string', default: '100' },
      state: { type: 'string', default: '.justmail/imap.json' },
      reset: { type: 'boolean' },
      help: { type: 'boolean' },
    } }));
  } catch {
    throw new SyncError('Usage: npm run imap:sync -- [--limit 1–1000] [--state FILE] [--reset]');
  }
  if (options.help) {
    console.log('Usage: npm run imap:sync -- [--limit 1–1000] [--state FILE] [--reset]');
    console.log('See docs/imap.md for connection settings.');
    return null;
  }

  const env = process.env;
  for (const name of ['IMAP_HOST', 'IMAP_USER', 'IMAP_PASSWORD', 'JUSTMAIL_URL']) {
    if (!env[name]) throw new SyncError('Set ' + name + ' before running the connector.');
  }
  const port = Number(env.IMAP_PORT ?? '993');
  const limit = Number(options.limit);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new SyncError('IMAP_PORT must be a valid TLS port.');
  if (!/^\d+$/.test(options.limit) || !Number.isInteger(limit) || limit < 1 || limit > 1000) {
    throw new SyncError('--limit must be an integer from 1 to 1000.');
  }
  if (env.IMAP_FALLBACK_FROM && !emailPattern.test(env.IMAP_FALLBACK_FROM)) {
    throw new SyncError('IMAP_FALLBACK_FROM must be a valid email address.');
  }

  let url;
  try { url = new URL(env.JUSTMAIL_URL); } catch { throw new SyncError('Set JUSTMAIL_URL to the JustMail site origin.'); }
  const local = url.protocol === 'http:' && loopbackHosts.has(url.hostname);
  if ((!local && url.protocol !== 'https:') || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new SyncError('JUSTMAIL_URL must be an HTTPS origin or an HTTP loopback origin.');
  }
  if (!local && (!env.JUSTMAIL_ACCESS_CLIENT_ID || !env.JUSTMAIL_ACCESS_CLIENT_SECRET)) {
    throw new SyncError('Set JUSTMAIL_ACCESS_CLIENT_ID and JUSTMAIL_ACCESS_CLIENT_SECRET.');
  }
  const headers = { 'Content-Type': 'message/rfc822' };
  if (local) headers.Origin = url.origin;
  else {
    headers['CF-Access-Client-Id'] = env.JUSTMAIL_ACCESS_CLIENT_ID;
    headers['CF-Access-Client-Secret'] = env.JUSTMAIL_ACCESS_CLIENT_SECRET;
  }
  const folder = env.IMAP_FOLDER || 'INBOX';
  const mailbox = env.JUSTMAIL_MAILBOX;
  if (mailbox && !mailboxIdPattern.test(mailbox)) throw new SyncError('JUSTMAIL_MAILBOX must be a configured mailbox ID.');
  if (mailbox) headers['X-Mailbox'] = mailbox;
  const identityParts = [env.IMAP_HOST.toLowerCase(), port, env.IMAP_USER, folder, url.origin];
  if (mailbox && mailbox !== 'default') identityParts.push(mailbox);
  const identity = createHash('sha256').update(JSON.stringify(identityParts)).digest('hex');
  return {
    imap: {
      host: env.IMAP_HOST, port, secure: true, logger: false, disableAutoIdle: true,
      tls: { rejectUnauthorized: true, minVersion: 'TLSv1.2' },
      connectionTimeout: 20_000, greetingTimeout: 20_000, socketTimeout: 45_000,
      auth: { user: env.IMAP_USER, pass: env.IMAP_PASSWORD },
    },
    folder, identity, limit, reset: options.reset, path: resolve(options.state),
    endpoint: new URL('/api/v1/import', url), statusEndpoint: new URL('/api/v1/connectors/imap', url), mailbox, headers, fallbackFrom: env.IMAP_FALLBACK_FROM,
  };
}

async function loadCheckpoint(path) {
  let content;
  try { content = await readFile(path, 'utf8'); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new SyncError('Could not read the checkpoint file.');
  }
  let checkpoint;
  try { checkpoint = JSON.parse(content); } catch { throw new SyncError('Checkpoint is invalid. Restore it or choose a new --state path.'); }
  if (!checkpoint || checkpoint.version !== 1 || !/^[a-f0-9]{64}$/.test(checkpoint.identity ?? '') ||
      !/^\d+$/.test(checkpoint.uidValidity ?? '') || !Number.isInteger(checkpoint.lastUid) ||
      checkpoint.lastUid < 0 || checkpoint.lastUid > maxUid) {
    throw new SyncError('Checkpoint is invalid. Restore it or choose a new --state path.');
  }
  return checkpoint;
}

async function saveCheckpoint(path, checkpoint) {
  const temporary = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temporary, JSON.stringify(checkpoint, null, 2) + '\n', { mode: 0o600, flag: 'wx', flush: true });
    await rename(temporary, path);
  } catch {
    await unlink(temporary).catch(() => {});
    throw new SyncError('Could not save the checkpoint. The next run can safely retry the last import.');
  }
}

async function importMessage(config, message, uid) {
  const from = message.envelope?.from?.find(sender => emailPattern.test(sender.address ?? ''))?.address ?? config.fallbackFrom;
  if (!from) throw new SyncError('UID ' + uid + ' has no usable From address. Check IMAP_FALLBACK_FROM in the setup guide.');
  let response;
  try {
    response = await fetch(config.endpoint, {
      method: 'POST',
      headers: { ...config.headers, 'X-Envelope-From': from },
      body: message.source,
      signal: AbortSignal.timeout(30_000),
      redirect: 'error',
    });
  } catch {
    throw new SyncError('Could not reach the import API for UID ' + uid + '. Check connectivity and retry.');
  }
  if (response.status !== 200 && response.status !== 201) {
    await response.body?.cancel();
    throw new SyncError('Import API returned HTTP ' + response.status + ' for UID ' + uid + '. The checkpoint was not advanced.');
  }
  const result = await response.json().catch(() => null);
  if (typeof result?.id !== 'string' || !result.id || result.created !== (response.status === 201)) {
    throw new SyncError('Import API returned an unexpected response for UID ' + uid + '. The checkpoint was not advanced.');
  }
  return result.created;
}

async function syncMailbox(config, client, previous) {
  const { uidValidity, uidNext } = client.mailbox;
  if (typeof uidValidity !== 'bigint' || uidValidity < 1n || uidValidity > BigInt(maxUid) ||
      !Number.isInteger(uidNext) || uidNext < 1 || uidNext > maxUid) {
    throw new SyncError('The IMAP server did not supply valid UID metadata.');
  }
  const generation = String(uidValidity);
  if (previous && previous.uidValidity !== generation && !config.reset) {
    throw new SyncError('UIDVALIDITY changed. Run with --reset to rescan this folder from its first UID.');
  }
  const checkpoint = {
    version: 1,
    identity: config.identity,
    uidValidity: generation,
    lastUid: config.reset ? 0 : previous?.lastUid ?? 0,
  };
  if (checkpoint.lastUid >= uidNext) throw new SyncError('IMAP UIDNEXT is inconsistent with the checkpoint.');

  const firstUid = checkpoint.lastUid + 1;
  const lastUid = uidNext - 1;
  const candidates = firstUid > lastUid || client.mailbox.exists === 0 ? []
    : await client.search({ uid: firstUid + ':' + lastUid }, { uid: true });
  if (!Array.isArray(candidates) || candidates.some(uid => !Number.isInteger(uid) || uid < firstUid || uid > lastUid)) {
    throw new SyncError('IMAP UID search failed or returned invalid results.');
  }
  const uids = [...new Set(candidates)].sort((a, b) => a - b);
  if (config.reset) await saveCheckpoint(config.path, checkpoint);

  let imported = 0;
  let existing = 0;
  for (const uid of uids.slice(0, config.limit)) {
    const message = await client.fetchOne(String(uid), {
      envelope: true,
      size: true,
      source: { start: 0, maxLength: maxRawSize + 1 },
    }, { uid: true });
    if (message?.size > maxRawSize || message?.source?.length > maxRawSize) {
      throw new SyncError('UID ' + uid + ' exceeds the JustMail 10 MiB import limit. The checkpoint was not advanced.');
    }
    if (message?.uid !== uid || !Buffer.isBuffer(message.source) || message.source.length === 0 || message.source.length !== message.size) {
      throw new SyncError('Could not read complete MIME for UID ' + uid + '. The checkpoint was not advanced.');
    }

    if (await importMessage(config, message, uid)) imported++;
    else existing++;
    checkpoint.lastUid = uid;
    await saveCheckpoint(config.path, checkpoint);
  }

  const remaining = Math.max(0, uids.length - config.limit);
  console.log(`Imported ${imported}, already present ${existing}, remaining in scan ${remaining}.`);
  return { imported, existing, remaining };
}

async function run(config) {
  const lockPath = config.path + '.lock';
  try {
    await mkdir(dirname(config.path), { recursive: true, mode: 0o700 });
    await mkdir(lockPath, { mode: 0o700 });
  } catch (error) {
    if (error.code === 'EEXIST') throw new SyncError('A sync already holds this checkpoint lock. See docs/imap.md for recovery.');
    throw new SyncError('Could not lock the checkpoint file.');
  }

  try {
    const previous = await loadCheckpoint(config.path);
    if (previous && previous.identity !== config.identity) {
      throw new SyncError('This checkpoint belongs to a different source or destination. Choose a different --state file.');
    }
    const client = new ImapFlow(config.imap);
    client.on('error', () => {});
    try {
      await client.connect();
      const lock = await client.getMailboxLock(config.folder, { readOnly: true });
      try { return await syncMailbox(config, client, previous); }
      finally { lock.release(); }
    } finally {
      if (client.usable) await client.logout().catch(() => {});
      client.close();
    }
  } finally {
    await rmdir(lockPath);
  }
}

async function report(config, state, counts = { imported: 0, existing: 0, remaining: 0 }) {
  if (!config?.mailbox) return;
  try {
    const response = await fetch(config.statusEndpoint, {
      method: 'POST', headers: { ...config.headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ mailbox: config.mailbox, state, ...counts }),
      signal: AbortSignal.timeout(5000), redirect: 'error',
    });
    await response.body?.cancel();
    if (response.status !== 204) throw new Error('Status endpoint rejected report');
  } catch {
    console.warn('Could not update the JustMail sync status.');
  }
}

let config;
try {
  config = configuration();
  if (config) await report(config, 'completed', await run(config));
} catch (error) {
  await report(config, 'failed');
  console.error(error instanceof SyncError ? error.message : 'IMAP sync failed. Check TLS, credentials and the selected folder, then retry.');
  process.exitCode = 1;
}
