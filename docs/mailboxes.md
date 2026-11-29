# Mailboxes and aliases

JustMail supports multiple mailboxes in one Cloudflare deployment. The signed-in owner chooses a mailbox in the web app. Each mailbox has its own inbox, sent mail, search, conversations and drafts.

Choose the transport for each mailbox:

| Mode | Incoming email | Outgoing email |
| --- | --- | --- |
| `cloudflare` | Cloudflare Email Routing to the Worker | Cloudflare Email Sending |
| `imap-smtp` | The read-only IMAP connector on a machine you control | Authenticated SMTP from the Worker to your current provider |

The IMAP + SMTP option can keep the MX records and address of an existing hosted mailbox. The web hostname still uses Cloudflare Workers and Access. You can mix both modes in one installation.

## Configure an installation

For a single address, choose the transport in `npm run setup -- --wizard` or supply `--mode imap-smtp`. For multiple addresses, save mailbox definitions to a local `mailboxes.json` and pass `--mailboxes mailboxes.json` to the setup command. This file contains addresses and transport selections only.

```json
[
  {
    "id": "default",
    "address": "me@example.com",
    "mode": "cloudflare",
    "aliases": [
      { "address": "support@example.com", "send": true },
      { "address": "receipts@example.com" }
    ]
  },
  {
    "id": "provider",
    "address": "me@example.net",
    "mode": "imap-smtp",
    "aliases": [{ "address": "alias@example.net", "send": true }]
  }
]
```

Keep the first mailbox ID as `default`. On existing installations, use the original address for that mailbox. Migration 0003 assigns existing mail and drafts to it. Keep mailbox IDs stable across deployments. All primary addresses and aliases must be unique within the installation.

For Cloudflare mailboxes, create an Email Routing rule to this Worker for each address that should receive mail. Onboard all sending domains in Email Sending. The setup command adds primary addresses and send-enabled aliases to the Worker binding's sender allowlist.

For provider mailboxes, upload a JSON object as the `SMTP_CREDENTIALS` Worker secret. Keys correspond to mailbox IDs. Use your provider's app password or SMTP credentials and keep them out of the mailbox definition file.

```json
{
  "provider": {
    "host": "smtp.example.net",
    "port": 587,
    "user": "me@example.net",
    "password": "replace-with-an-app-password"
  }
}
```

```sh
npx wrangler secret put SMTP_CREDENTIALS --config wrangler.production.json < .env.smtp.json
```

Use port 465 for implicit TLS or 587 for mandatory STARTTLS. For a different SMTP submission port add `"secure": true` to select implicit TLS, or `"secure": false` to require STARTTLS. JustMail requires certificate validation and SMTP authentication. The Worker must be able to reach your provider's public SMTP submission endpoint.

Follow the [IMAP guide](imap.md) and set `JUSTMAIL_MAILBOX` to the provider mailbox ID. The mailbox view shows the latest reported sync, including errors and pending backfill.

## Use aliases

An alias routes into its parent mailbox. Send from the alias only when it has `"send": true` and the sending provider authorizes that identity. When replying, JustMail selects the incoming alias if sending is enabled. Otherwise the primary address is used.

Cloudflare routing uses the actual delivery address. For IMAP imports JustMail looks for a unique configured alias in `Delivered-To` or `X-Original-To`, or in `To` when delivery headers are absent. If no unique alias is available, the mail uses the primary address. An API client that knows the delivery address can send `X-Envelope-To` explicitly.
