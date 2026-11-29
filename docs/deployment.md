# Deployment and operations

The [quick start](../README.md#deploy-to-cloudflare) configures the Worker, Access, inbound routing and sending. The web hostname must be covered by the Access application from its root. JustMail verifies the signed Access JWT on every asset and API request, including issuer, audience, expiry and mailbox identity. Deploying the production entry point without the correct Access values fails closed.

To use several addresses or a provider account with IMAP and SMTP, follow the [mailbox configuration guide](mailboxes.md).

## Manual setup and upgrades

Run `npm run setup` with the quick-start options and add `--config-only` to write configuration without contacting Cloudflare. Once the bindings exist, review and apply database migrations before publishing a new Worker version:

```sh
npm ci
npx wrangler d1 migrations apply DB --remote --config wrangler.production.json
npx wrangler deploy --config wrangler.production.json
```

The first deployment normally provisions the bindings before applying the initial migration. Wait for both operations to complete before enabling the Email Routing rule.

If you configured Web Push, keep using the same VAPID key pair during upgrades. To configure keys during an initial setup, add `--secrets-file .dev.vars.push.json` to the setup command. If you rotate keys, remove and re-enable the browser’s subscription.

## Live smoke test

Use an external test mailbox that you control and a unique subject such as `JustMail smoke 2026-11-30T12:00Z`.

1. Open the web hostname in a private window and complete the Cloudflare Access sign-in as the configured owner. Confirm the expected mailbox address appears.
2. In **Settings → Deployment checks**, run the read-only checks. A green database check confirms the mailbox schema is reachable. The storage check confirms the R2 bucket can be listed. The sender and Push rows indicate configuration is present.
3. From the external mailbox, send your test message to the configured address. Refresh the JustMail inbox, search for its full subject and open it. For a provider mailbox, run its IMAP connector and check the mailbox sync status. For a Cloudflare mailbox, look for the event in [Email Routing activity](https://developers.cloudflare.com/email-service/observability/logs/) and verify the routing rule points to this Worker.
4. Reply from JustMail. Confirm the reply appears in Sent and the external mailbox receives it. For Cloudflare mailboxes, verify Email Sending activity. For provider mailboxes, verify acceptance at the SMTP provider when its activity log is available. For a free Workers plan, use a destination verified in the Cloudflare account.
5. In the desktop browser, enable Web Push in Settings, send the built-in test notification and confirm that the OS displays it. On iOS or iPadOS, install JustMail from Safari using **Add to Home Screen**, open the installed app, then enable and test Web Push there. Send a second external test email with JustMail closed. Open the OS notification and verify that it navigates to the message after Access sign-in if required.

Record the deployment version, timestamp, reached stages and any provider status or HTTP code. Keep real subjects, addresses, message contents, credentials and push endpoints out of shared evidence. A test notification accepted by the push service confirms provider acceptance. Check the actual device for delivery.

## Data and limits

- D1 stores message text, metadata, folder/read state, outbound submission state and registered push devices. R2 stores original MIME for received and imported mail, along with outgoing attachment files. Leave public bucket access disabled.
- The source message is limited to 10 MiB. The UI and message API show up to 300,000 characters of body text and the first 200 attachments. The original download preserves the full message. Search covers addresses, subject, preview and the indexed message text. The migration rebuilds the text index for stored messages. Conversations use incoming References headers captured after the upgrade, Message-IDs previously stored, and replies sent through JustMail.
- The reader defaults to plain text. Formatted email uses a sanitized, sandboxed HTML document and strips active content. Remote images stay blocked until the reader enables them for this message. Downloads are served as attachments.
- The browser service worker receives notifications and opens messages. Mail and attachments require an active connection and are never cached by the service worker.
- Trash retains messages until the operator explicitly removes them from storage. Use the [EML archive guide](archive.md) to move mail between installations. Export D1 and back up R2 separately before storage changes if you also need application state.
- Notification delivery is best effort. Browser push support and provider acceptance vary, and mailbox delivery does not depend on successful push delivery. The most recent 20 registered devices receive new-mail notifications. Remove expired devices from D1 or use the in-app unsubscribe control on those devices.
- Outgoing mail supports up to 10 non-empty attachments and 8 MiB combined. An uncertain provider response can leave staging objects in R2. Keep those objects while reconciling the submission.
- A send response confirms that the sending provider accepted the submission. Check Email Sending activity for final delivery and uncertain outcomes. JustMail keeps the original idempotency key pending when acceptance is uncertain to avoid a duplicate send.
