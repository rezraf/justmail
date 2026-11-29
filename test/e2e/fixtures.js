export const from = 'sender@example.com';
export const to = 'me@example.com';

export const eml = (subject, id, body = 'Delivery confirmed.') => [
  'From: Sender <sender@example.com>',
  'To: ' + to,
  'Reply-To: replies@example.com',
  'Subject: ' + subject,
  'Message-ID: <' + id + '@example.com>',
  'MIME-Version: 1.0',
  'Content-Type: multipart/mixed; boundary=demo',
  '',
  '--demo',
  'Content-Type: text/html; charset=UTF-8',
  '',
  '<p>' + body + '</p><img src="https://example.com/tracking.png">',
  '--demo',
  'Content-Type: text/plain; name=receipt.txt',
  'Content-Disposition: attachment; filename=receipt.txt',
  '',
  'Receipt 123',
  '--demo--',
  '',
].join('\r\n');

export function importMail(request, data) {
  return request.post('/api/v1/import', { data, headers: {
    Origin: 'http://127.0.0.1:8788', 'Content-Type': 'message/rfc822', 'X-Envelope-From': from,
  } });
}

export const origin = { Origin: 'http://127.0.0.1:8788' };
