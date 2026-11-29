import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createServer } from 'node:tls';
import { promisify } from 'node:util';
import PostalMime from 'postal-mime';

const exec = promisify(execFile);

test('SMTP delivers the chosen alias and attachment over a verified, authenticated TLS connection', async t => {
  const path = await mkdtemp(join(tmpdir(), 'justmail-smtp-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  const key = join(path, 'test.key');
  const cert = join(path, 'test.crt');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost', '-keyout', key, '-out', cert], { stdio: 'ignore' });

  let credentials;
  let sender;
  let recipient;
  let mime;
  const server = createServer({ key: await readFile(key), cert: await readFile(cert) }, socket => {
    socket.setEncoding('utf8');
    socket.write('220 localhost ESMTP\r\n');
    let buffer = '';
    let data = null;
    socket.on('data', chunk => {
      buffer += chunk;
      let end;
      while ((end = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (data && line === '.') {
          mime = data.join('\r\n');
          data = null;
          socket.write('250 Accepted\r\n');
        } else if (data) {
          data.push(line.replace(/^\.\./, '.'));
        } else if (line.startsWith('EHLO ')) {
          socket.write('250-localhost\r\n250 AUTH PLAIN\r\n');
        } else if (line.startsWith('AUTH PLAIN ')) {
          credentials = Buffer.from(line.slice(11), 'base64').toString();
          socket.write('235 Authenticated\r\n');
        } else if (line.startsWith('MAIL FROM:')) {
          sender = line;
          socket.write('250 Sender OK\r\n');
        } else if (line.startsWith('RCPT TO:')) {
          recipient = line;
          socket.write('250 Recipient OK\r\n');
        } else if (line === 'DATA') {
          data = [];
          socket.write('354 End with CRLF dot CRLF\r\n');
        } else if (line === 'QUIT') {
          socket.end('221 Goodbye\r\n');
        } else {
          socket.write('500 Unexpected command\r\n');
        }
      }
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const runner = `
    import { sendSmtp } from './src/smtp.js';
    const receipt = await sendSmtp({
      host: 'localhost', port: Number(process.env.TEST_SMTP_PORT), secure: true,
      user: 'mailbox@example.com', password: 'test-application-password',
    }, {
      from: 'alias@example.com', to: 'destination@example.com', subject: 'SMTP fixture', text: 'Plain text.',
      headers: { 'In-Reply-To': '<original@example.com>' },
      attachments: [{ filename: 'archive.bin', type: 'application/octet-stream', content: 'AID/' }],
    });
    process.stdout.write(receipt.messageId);
  `;
  const result = await exec(process.execPath, ['--input-type=module', '-e', runner], {
    env: { ...process.env, NODE_EXTRA_CA_CERTS: cert, TEST_SMTP_PORT: String(server.address().port) },
    timeout: 10_000,
  });
  assert.match(result.stdout, /^<[^>]+@example\.com>$/);
  assert.equal(credentials, '\0mailbox@example.com\0test-application-password');
  assert.equal(sender, 'MAIL FROM:<alias@example.com>');
  assert.equal(recipient, 'RCPT TO:<destination@example.com>');
  const parsed = await PostalMime.parse(mime);
  assert.equal(parsed.from.address, 'alias@example.com');
  assert.equal(parsed.inReplyTo, '<original@example.com>');
  assert.deepEqual(Buffer.from(parsed.attachments[0].content), Buffer.from([0, 128, 255]));
});
