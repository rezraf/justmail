import { parseArgs } from 'node:util';
import { writeFile, readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { resolve } from 'node:path';

const { values } = parseArgs({ options: {
  host: { type: 'string' }, mailbox: { type: 'string' }, owner: { type: 'string' },
  team: { type: 'string' }, aud: { type: 'string' }, name: { type: 'string', default: 'justmail' },
  'service-id': { type: 'string' }, 'config-only': { type: 'boolean' }, 'secrets-file': { type: 'string' },
  wizard: { type: 'boolean' }, help: { type: 'boolean' },
} });

const usage = 'npm run setup -- --host mail.example.com --mailbox me@example.com --owner login@example.com --team example.cloudflareaccess.com --aud YOUR_ACCESS_AUD';
if (values.help) {
  console.log('npm run setup -- --wizard\n' + usage);
  process.exit();
}
if (values.wizard) {
  const prompts = createInterface({ input: process.stdin, output: process.stdout });
  const lines = prompts[Symbol.asyncIterator]();
  async function ask(label) {
    process.stdout.write(label + ' ');
    const response = await lines.next();
    if (response.done) throw new Error('Setup input ended before all answers were provided.');
    return response.value.trim();
  }
  try {
    console.log('Create a Cloudflare Access application for the web hostname before deploying.');
    for (const [key, label] of [
      ['host', 'Web hostname (mail.example.com):'],
      ['mailbox', 'Mailbox address (me@example.com):'],
      ['owner', 'Access sign-in email:'],
      ['team', 'Access team hostname (team.cloudflareaccess.com):'],
      ['aud', 'Access application audience tag:'],
    ]) {
      if (!values[key]) values[key] = await ask(label);
    }
    if (!process.argv.some(value => value === '--name' || value.startsWith('--name='))) {
      values.name = (await ask('Worker and storage name [justmail]:')) || values.name;
    }
    if (!values['service-id']) {
      values['service-id'] = await ask('Access service client ID [optional]:');
    }
    if (!values['config-only']) {
      values['config-only'] = !/^yes$/i.test(await ask('Deploy to Cloudflare now? [type yes to deploy, Enter to save locally]'));
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    prompts.close();
  }
  if (process.exitCode) process.exit(process.exitCode);
}
const hostname = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9]+$/;
const mailbox = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;
if (!hostname.test(values.host ?? '') || !mailbox.test(values.mailbox ?? '') || !mailbox.test(values.owner ?? '') ||
    !/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(values.team ?? '') || !/^[a-f0-9]{64}$/.test(values.aud ?? '') ||
    !/^[a-z][a-z0-9-]{2,47}$/.test(values.name) ||
    (values['service-id'] && !/^[a-f0-9]{32}\.access$/.test(values['service-id']))) {
  console.error(usage);
  process.exit(1);
}
const name = values.name;
const file = 'wrangler.production.json';
const base = JSON.parse(await readFile('wrangler.jsonc', 'utf8'));
const config = {
  ...base,
  name,
  main: 'src/index.js',
  routes: [{ pattern: values.host, custom_domain: true }],
  d1_databases: [{ binding: 'DB', database_name: name }],
  r2_buckets: [{ binding: 'MAIL', bucket_name: name }],
  send_email: [{ name: 'EMAIL', allowed_sender_addresses: [values.mailbox] }],
  vars: {
    MAILBOX_ADDRESS: values.mailbox,
    ACCESS_OWNER: values.owner,
    ACCESS_TEAM: values.team,
    ACCESS_AUD: values.aud,
    ...(values['service-id'] ? { ACCESS_SERVICE_ID: values['service-id'] } : {}),
  },
};
await writeFile(file, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
console.log('Wrote ' + file);
if (values['config-only']) process.exit();

function wrangler(...args) {
  const result = spawnSync(process.execPath, ['node_modules/wrangler/bin/wrangler.js', ...args, '--config', file], { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

const secrets = values['secrets-file'] ? ['--secrets-file', resolve(values['secrets-file'])] : [];
wrangler('deploy', ...secrets);
wrangler('d1', 'migrations', 'apply', 'DB', '--remote');
console.log('Web inbox: https://' + values.host);
console.log('Point the mailbox address to this Worker in Email Routing when ready.');
