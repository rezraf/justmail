# Signed new-mail webhooks

Use webhooks to react to mail after JustMail stores it. The event contains identifiers and time. A receiver can use a separate read-scoped API token to fetch the message when it needs content.

## Configure destinations

Create a local file such as `webhooks.json`:

```json
[
  { "id": "automation", "url": "https://hooks.example.com/justmail", "mailboxes": ["default"] }
]
```

Run the setup command with `--webhooks webhooks.json`. It sets the endpoints and enables a once-per-minute Cron Trigger. To update an existing generated configuration directly, add the endpoint list at `vars.WEBHOOKS` and add `"triggers": { "crons": ["* * * * *"] }` at the top level. Destinations must be public HTTPS URLs. Keep authentication credentials out of their paths and query strings. Keep endpoint IDs stable and use a new ID when replacing a receiver with an unrelated destination.

Create at least 32 random characters for each HMAC secret. Upload a JSON object keyed by endpoint ID as the `WEBHOOK_SECRETS` Worker secret:

```sh
npx wrangler secret put WEBHOOK_SECRETS --config wrangler.production.json < .env.webhooks.json
```

If `mailboxes` is omitted, the destination receives events from all configured mailboxes. Duplicate imports of the same message do not queue duplicate events for a mailbox.

## Verify a webhook

A request has `JustMail-Event-Id`, `JustMail-Timestamp` (Unix seconds), and `JustMail-Signature` headers. The signature is `v1=` followed by the lowercase hex HMAC-SHA256 of the timestamp, a dot, and the exact raw body bytes. Use the secret for this endpoint.

Reject timestamps outside your allowed window (for example five minutes), compute the MAC before parsing or reserializing JSON, and compare it in constant time. Store the event ID with your applied action so retries are idempotent. Return a 2xx for a previously applied ID. Each retry carries the same event ID and a fresh timestamp.

```json
{
  "id": "message-id.automation",
  "type": "message.received",
  "occurredAt": 1795980000000,
  "mailboxId": "default",
  "messageId": "message-id"
}
```

Network errors and HTTP 408, 425, 429 and 5xx are retried up to six delivery attempts with exponential delays. Other non-2xx responses are recorded as failures. Redirects are never followed. A timeout can occur after the receiver applied the event, so deduplication still matters. Open **Settings → Webhook deliveries** to inspect recent outcomes and their attempt history. Response bodies and message contents are not recorded in the delivery log.
