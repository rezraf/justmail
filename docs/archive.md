# Export and restore a mailbox

Download an individual message with **Download .eml** in the reader. Received mail is exported byte-for-byte from its original MIME. JustMail reconstructs MIME for sent mail from its stored headers, text and attachments.

For a portable archive, use the CLI from the repository root. Configure `JUSTMAIL_URL` with the deployment origin, along with the Cloudflare Access service credentials `JUSTMAIL_ACCESS_CLIENT_ID` and `JUSTMAIL_ACCESS_CLIENT_SECRET`. The token needs the `backup` scope for export, and both `backup` and `restore` for verified restoration. Limit it to the mailbox being moved.

```sh
npm ci
node --env-file=.env.archive scripts/mail-archive.mjs export ./mail-archive --mailbox default
npm run mail:archive -- verify ./mail-archive
node --env-file=.env.destination scripts/mail-archive.mjs restore ./mail-archive
```

The export directory must be new. It contains one `.eml` per message and a manifest with SHA-256 checksums, direction, folder, read state, delivery addresses, arrival time and thread links. Keep the archive private. Use the same mailbox ID at the destination. Repeat the command for each mailbox you want to archive. Pause automated imports and avoid changes during export if you need a consistent point-in-time copy.

Before restoring anything the CLI verifies every local file. After each successful restore it downloads the target MIME and verifies those bytes again. Repeating the command skips identical messages and keeps newer folder or read changes. A conflicting record stops restoration. Restore inserts records directly into the mailbox and does not resend mail or generate new-mail notifications or webhook deliveries.

This is a mail archive. Keep configuration, credentials, and D1/R2 backups separately if you also need drafts, delivery logs, push subscriptions, pending send attempts, or provider connection settings. Apply all D1 migrations to the destination before restoring.
