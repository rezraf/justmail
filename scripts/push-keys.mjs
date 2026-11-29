import { writeFile } from 'node:fs/promises';

const output = process.argv[2] ?? '.dev.vars.push.json';
const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const publicKey = Buffer.from(await crypto.subtle.exportKey('raw', keys.publicKey)).toString('base64url');
const { d: privateKey } = await crypto.subtle.exportKey('jwk', keys.privateKey);

await writeFile(output, JSON.stringify({ VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey }, null, 2) + '\n', {
  flag: 'wx', mode: 0o600,
});
console.log('Wrote VAPID keys to ' + output);
