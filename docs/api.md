# Integrate with JustMail

By default, mailbox list, import and send operations use the deployment’s default mailbox. Use `mailbox` on message and draft list queries, `X-Mailbox` on imports and `mailbox` when sending to select another configured mailbox. For replies JustMail can infer the mailbox from the original message. API responses have `Cache-Control: private, no-store`. See [OpenAPI](openapi.yaml) for endpoints and response shapes.

## Authenticate a backend

1. Create a [Cloudflare Access service token](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/) and add a **Service Auth** policy including that token to the same Access application.
2. Generate your configuration with `npm run setup -- … --service-id YOUR_CLIENT_ID`, or add `ACCESS_SERVICE_ID` to the production Wrangler variables and redeploy.
3. Pass `CF-Access-Client-Id` and `CF-Access-Client-Secret` on requests. Keep the secret on the server. The service token has mailbox API access, including sending and reading messages. Browser sessions use the Access login and send a same-origin `Origin` on write operations.

```sh
curl --fail-with-body 'https://mail.example.com/api/v1/messages?folder=inbox&q=receipt' \
  -H "CF-Access-Client-Id: $ACCESS_CLIENT_ID" \
  -H "CF-Access-Client-Secret: $ACCESS_CLIENT_SECRET"
```

Fetch additional pages with the returned `cursor` while retaining the same `folder` and `q`. The cursor is opaque to clients.

## Limit service tokens to specific mailboxes and operations

Create a separate Cloudflare Access service token per integration and allow it with a Service Auth policy. Configure JustMail with `--service-scopes access-scopes.json`. The JSON object maps each Access client ID to its permitted mailbox IDs and operations.

```json
{
  "0123456789abcdef0123456789abcdef.access": {
    "mailboxes": ["provider"],
    "scopes": ["import", "sync"]
  }
}
```

Available scopes are `read` (list and fetch mail or attachments), `manage` (read-state and folder changes), `import` (ingest MIME), `send` (submit outbound mail), `sync` (report IMAP status), `backup` (enumerate the archive and fetch MIME), and `restore` (restore archived messages). Specify the mailbox explicitly for any token whose grant excludes the default mailbox. Drafts, deployment diagnostics, Web Push management, and webhook logs remain owner-only.

For existing deployments, setting `vars.ACCESS_SERVICE_SCOPES` disables the legacy full-access `ACCESS_SERVICE_ID` path. Include the Access client ID in the new map before using it. Leave the map unset only when intentionally retaining the original full-access token. JustMail stores only client IDs and their grants. Rotate or revoke credentials in Cloudflare Access.

## Import existing mail

For a remote IMAP folder, use the [resumable IMAP connector](imap.md).

Send original RFC 5322 bytes with `Content-Type: message/rfc822` and set `X-Envelope-From` to the sender address. Save a provider message ID on your side if synchronizing repeatedly. JustMail deduplicates byte-identical imports, but MIME headers added during forwarding can change the bytes.

```sh
curl --fail-with-body 'https://mail.example.com/api/v1/import' \
  -H "CF-Access-Client-Id: $ACCESS_CLIENT_ID" \
  -H "CF-Access-Client-Secret: $ACCESS_CLIENT_SECRET" \
  -H 'Content-Type: message/rfc822' \
  -H 'X-Envelope-From: sender@example.com' \
  --data-binary @message.eml
```

The response is `201` for a new message and `200` for an existing one.

## Send mail

Create a UUID v4 for the `Idempotency-Key` header. Use the same key and payload when retrying after a network interruption. Change the key only for a new submission. Set `replyTo` to the JustMail ID of a received message to attach reply headers when its original Message-ID is available.

```sh
curl --fail-with-body 'https://mail.example.com/api/v1/send' \
  -H "CF-Access-Client-Id: $ACCESS_CLIENT_ID" \
  -H "CF-Access-Client-Secret: $ACCESS_CLIENT_SECRET" \
  -H 'Content-Type: application/json' \
  -H "Idempotency-Key: $(node -p 'crypto.randomUUID()')" \
  --data '{"to":"recipient@example.com","subject":"Hello","text":"Hi from JustMail."}'
```

For attachments, use `multipart/form-data` with the same fields and one `attachments` part per file. Include up to 10 non-empty files and 8 MiB combined. Retry with the same files, names, media types and order. The sent message exposes attachment metadata and the same authorized download URLs as received mail.

```sh
curl --fail-with-body 'https://mail.example.com/api/v1/send' \
  -H "CF-Access-Client-Id: $ACCESS_CLIENT_ID" \
  -H "CF-Access-Client-Secret: $ACCESS_CLIENT_SECRET" \
  -H "Idempotency-Key: $(node -p 'crypto.randomUUID()')" \
  --form-string 'to=recipient@example.com' \
  --form-string 'subject=Documents' \
  --form-string 'text=Please see the attached documents.' \
  --form 'attachments=@notes.txt;type=text/plain' \
  --form 'attachments=@receipt.pdf;type=application/pdf'
```

A `202` confirms provider acceptance. If the API returns `send_unknown`, reconcile the original submission in Email Sending before deciding whether to send again. A conflicting key returns `409`.

If the response is `503 attachment_storage_failed`, Email Sending was not called. Retry with the same key and payload. A `413 attachment_limit` indicates too many files or bytes, and `400 invalid_attachment` indicates an invalid file.

## Conversations and drafts

The message search matches addresses, subjects and previews and finds word sequences in the full stored text. `GET /api/v1/messages/{id}/thread` lists related messages across folders, oldest first. The link is based on email references and JustMail replies.

Drafts are available to the signed-in owner. Create a draft with a UUID v4 and revision zero, then reuse the current revision to save or discard it. A stale revision returns `409 draft_conflict`. To send a saved draft, set `draftId`, `draftRevision` and use the draft ID as the idempotency key. Provider acceptance removes that revision. Files selected in Compose remain in that browser until sending.

## Mailbox routing

Pass `mailbox=*` to aggregate the message list across all mailboxes the current identity can read. Search, ordering, unread counts, and pagination use that same scope. The signed-in owner can also aggregate drafts. Write operations still target one explicit or inferred mailbox.

Read configured mailboxes and their aliases in `GET /api/v1/session`. When sending, optional `from` must be the selected mailbox's primary address or a send-enabled alias. Imports can specify `X-Envelope-To` for a known configured delivery address. IMAP connectors report status to `POST /api/v1/connectors/imap`, and owner sessions read it with the mailbox ID in the query. See [Mailbox setup](mailboxes.md) for transport and alias behavior.

For outbound notifications to an integration, use [signed new-mail webhooks](webhooks.md).

The [archive guide](archive.md) documents checked export and restore. The HTML reader shares the same mailbox read permissions as a message and blocks remote images by default.
