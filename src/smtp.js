import nodemailer from 'nodemailer';

const hostname = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9]+$/i;

export function smtpCredentials(env, id) {
  let credentials;
  try { credentials = JSON.parse(env.SMTP_CREDENTIALS ?? '{}')[id]; } catch { return null; }
  if (!credentials || typeof credentials.host !== 'string' || !hostname.test(credentials.host) ||
      (!Number.isInteger(credentials.port) || credentials.port < 1 || credentials.port > 65535 || credentials.port === 25) ||
      (credentials.secure !== undefined && typeof credentials.secure !== 'boolean') || typeof credentials.user !== 'string' || !credentials.user ||
      typeof credentials.password !== 'string' || !credentials.password) return null;
  return credentials;
}

export async function sendSmtp(credentials, payload) {
  const { host, port, user, password, secure = port === 465 } = credentials;
  const transport = nodemailer.createTransport({
    host, port, secure, requireTLS: !secure,
    auth: { user, pass: password }, tls: { rejectUnauthorized: true, servername: host },
    dnsTimeout: 5000, connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 12000,
    disableFileAccess: true, disableUrlAccess: true,
  });
  try {
    const receipt = await transport.sendMail({
      ...payload, from: { address: payload.from, name: '' }, to: { address: payload.to, name: '' },
      attachments: payload.attachments?.map(part => ({
        filename: part.filename, contentType: part.type, content: part.content, encoding: 'base64',
      })),
    });
    if (!receipt.accepted?.length || !receipt.messageId) throw new Error('SMTP acceptance not confirmed');
    return { messageId: receipt.messageId };
  } finally {
    transport.close();
  }
}
