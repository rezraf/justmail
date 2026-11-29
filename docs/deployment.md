# Deployment and operations

The [quick start](../README.md#deploy-to-cloudflare) configures the Worker, Access, inbound routing and sending. The web hostname must be covered by the Access application from its root. JustMail verifies the signed Access JWT on every asset and API request, including issuer, audience, expiry and mailbox identity. Deploying the production entry point without the correct Access values fails closed.

## Manual setup and upgrades

Run `npm run setup` with the quick-start options and add `--config-only` to write configuration without contacting Cloudflare. Once the bindings exist, review and apply database migrations before publishing a new Worker version:

```sh
npm ci
npx wrangler d1 migrations apply DB --remote --config wrangler.production.json
npx wrangler deploy --config wrangler.production.json
```

The first deployment normally provisions the bindings before applying the initial migration. Wait for both operations to complete before enabling the Email Routing rule.

If you configured Web Push, keep using the same VAPID key pair during upgrades. To configure keys during an initial setup, add `--secrets-file .dev.vars.push.json` to the setup command. If you rotate keys, remove and re-enable the browser’s subscription.

## Data and limits

- D1 stores message text, metadata, folder/read state, outbound submission state and registered push devices. R2 stores original MIME for received and imported mail, along with outgoing attachment files. Leave public bucket access disabled.
- The source message is limited to 10 MiB. The UI and message API show up to 300,000 characters of body text and the first 200 attachments. The original download preserves the full message. The inbox search covers addresses, subject and the short preview.
- The reader renders plain text. It converts HTML-only messages to text and avoids remote image requests. Downloads are served as attachments.
- The browser service worker receives notifications and opens messages. Mail and attachments require an active connection and are never cached by the service worker.
- Trash retains messages until the operator explicitly removes them from storage. Export D1 and back up R2 separately before storage changes.
- Notification delivery is best effort. Browser push support and provider acceptance vary, and mailbox delivery does not depend on successful push delivery. The most recent 20 registered devices receive new-mail notifications. Remove expired devices from D1 or use the in-app unsubscribe control on those devices.
- Outgoing mail supports up to 10 non-empty attachments and 8 MiB combined. An uncertain provider response can leave staging objects in R2. Keep those objects while reconciling the submission.
- A send response confirms that the sending provider accepted the submission. Check Email Sending activity for final delivery and uncertain outcomes. JustMail keeps the original idempotency key pending when acceptance is uncertain to avoid a duplicate send.
