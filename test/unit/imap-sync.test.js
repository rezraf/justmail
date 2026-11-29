import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer as httpServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createServer as tlsServer } from 'node:tls';
import { promisify } from 'node:util';

const exec = promisify(execFile);

function message(uid) {
  return Buffer.from([
    'From: Sender <sender@example.com>',
    'To: me@example.com',
    'Subject: Test ' + uid,
    'Message-ID: <' + uid + '@example.com>',
    '', 'Message ' + uid, '',
  ].join('\r\n'));
}

function imapFixture(credentials, mailbox) {
  const commands = [];
  const unsupported = [];
  const server = tlsServer(credentials, socket => {
    let buffer = '';
    socket.setEncoding('utf8');
    socket.write('* OK Test IMAP ready\r\n');
    socket.on('data', part => {
      buffer += part;
      for (;;) {
        const end = buffer.indexOf('\r\n');
        if (end < 0) break;
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const [tag, command, verb, arg] = line.split(' ');
        commands.push(command);
        const ok = response => socket.write((response ?? '') + tag + ' OK completed\r\n');
        if (command === 'CAPABILITY') ok('* CAPABILITY IMAP4rev1\r\n');
        else if (command === 'LOGIN') ok();
        else if (command === 'LIST' || command === 'LSUB') ok('* ' + command + ' (\\HasNoChildren) "/" "INBOX"\r\n');
        else if (command === 'EXAMINE') {
          ok('* FLAGS (\\Seen)\r\n* ' + mailbox.uids.length + ' EXISTS\r\n* 0 RECENT\r\n' +
            '* OK [UIDVALIDITY ' + mailbox.validity + '] UIDs valid\r\n' +
            '* OK [UIDNEXT ' + (Math.max(0, ...mailbox.uids) + 1) + '] next UID\r\n');
        } else if (command === 'UID' && verb === 'SEARCH') {
          const [, first, last] = line.match(/UID SEARCH UID (\d+):(\d+)/) ?? [];
          const found = mailbox.uids.filter(uid => uid >= Number(first) && uid <= Number(last)).toReversed();
          ok('* SEARCH' + (found.length ? ' ' + found.join(' ') : '') + '\r\n');
        } else if (command === 'UID' && verb === 'FETCH' && /BODY\.PEEK\[\]/.test(line)) {
          const uid = Number(arg);
          const source = message(uid);
          const sequence = mailbox.uids.indexOf(uid) + 1;
          const address = '(("Sender" NIL "sender" "example.com"))';
          const envelope = '(NIL "Test" ' + [address, address, address].join(' ') +
            ' NIL NIL NIL NIL NIL "<' + uid + '@example.com>")';
          ok('* ' + sequence + ' FETCH (UID ' + uid + ' RFC822.SIZE ' + source.length + ' ENVELOPE ' + envelope +
            ' BODY[]<0> {' + source.length + '}\r\n' + source.toString() + ')\r\n');
        } else if (command === 'LOGOUT') {
          ok('* BYE logging out\r\n');
          socket.end();
        } else {
          unsupported.push(command + ' ' + (verb ?? ''));
          socket.write(tag + ' BAD unsupported command\r\n');
        }
      }
    });
  });
  return { server, commands, unsupported };
}

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

test('IMAP CLI resumes a read-only TLS import, retries a failed UID, and handles UIDVALIDITY resets', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'justmail-imap-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const key = join(dir, 'tls.key');
  const cert = join(dir, 'tls.crt');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj',
    '/CN=localhost', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', key, '-out', cert], { stdio: 'ignore' });

  const mailbox = { validity: 8, uids: [3, 5, 9] };
  const imap = imapFixture({ key: await readFile(key), cert: await readFile(cert) }, mailbox);
  const imapPort = await listen(imap.server);
  t.after(() => imap.server.close());

  const received = [];
  const accepted = new Set();
  let fail = 5;
  const http = httpServer(async (request, response) => {
    const chunks = [];
    for await (const part of request) chunks.push(part);
    const raw = Buffer.concat(chunks);
    const uid = Number(raw.toString().match(/Subject: Test (\d+)/)?.[1]);
    received.push({ uid, sender: request.headers['x-envelope-from'], raw, path: request.url });
    if (uid === fail) {
      response.writeHead(503).end();
      return;
    }
    const created = !accepted.has(uid);
    accepted.add(uid);
    response.writeHead(created ? 201 : 200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ id: String(uid), created }));
  });
  const httpPort = await listen(http);
  t.after(() => http.close());

  const state = join(dir, 'state.json');
  const sync = (...args) => exec(process.execPath, ['scripts/imap-sync.mjs', '--state', state, ...args], {
    env: { ...process.env, IMAP_HOST: '127.0.0.1', IMAP_PORT: String(imapPort), IMAP_FOLDER: 'INBOX',
      IMAP_USER: 'test-user', IMAP_PASSWORD: 'fixture-credential', JUSTMAIL_URL: 'http://127.0.0.1:' + httpPort,
      NODE_EXTRA_CA_CERTS: cert },
    timeout: 10_000,
  });
  const checkpoint = async () => JSON.parse(await readFile(state, 'utf8'));
  assert.match((await sync('--limit', '1')).stdout, /Imported 1, already present 0, remaining in scan 2/);
  assert.equal((await checkpoint()).lastUid, 3);
  await assert.rejects(sync(), error => /HTTP 503 for UID 5/.test(error.stderr));
  assert.equal((await checkpoint()).lastUid, 3);
  fail = null;
  assert.match((await sync()).stdout, /Imported 2, already present 0, remaining in scan 0/);
  assert.equal((await checkpoint()).lastUid, 9);
  assert.match((await sync()).stdout, /Imported 0, already present 0, remaining in scan 0/);

  mailbox.validity = 9;
  mailbox.uids = [3, 10];
  await assert.rejects(sync(), error => /UIDVALIDITY changed/.test(error.stderr));
  assert.equal((await checkpoint()).uidValidity, '8');
  assert.match((await sync('--reset')).stdout, /Imported 1, already present 1/);
  assert.equal((await checkpoint()).uidValidity, '9');
  assert.equal((await checkpoint()).lastUid, 10);
  assert.deepEqual(received.map(entry => entry.uid), [3, 5, 5, 9, 3, 10]);
  for (const entry of received) {
    assert.equal(entry.path, '/api/v1/import');
    assert.equal(entry.sender, 'sender@example.com');
    assert.deepEqual(entry.raw, message(entry.uid));
  }
  assert.ok(imap.commands.includes('EXAMINE'));
  assert.ok(!imap.commands.includes('SELECT'));
  assert.deepEqual(imap.unsupported, []);
});
