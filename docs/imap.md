# Import an existing inbox over IMAP

Run the connector on a machine that can reach your mail provider's IMAP server and your JustMail deployment. It opens a single folder over TLS in read-only mode, imports original MIME through the existing HTTPS API, and leaves your provider's messages and flags intact. Your existing MX records can stay in place.

## Configure and run

1. Enable IMAP at your mail provider and create an app password if required. Get the IMAP hostname and implicit TLS port, usually 993.
2. Configure an [Access service token](api.md#authenticate-a-backend) for the JustMail deployment.
3. Save the following environment variables in a private `.env.imap` file. Give only the connector user read access to the file.

   ```dotenv
   IMAP_HOST=imap.example.com
   IMAP_PORT=993
   IMAP_USER=me@example.com
   IMAP_PASSWORD="replace-with-an-app-password"
   IMAP_FOLDER=INBOX
   JUSTMAIL_MAILBOX=provider
   JUSTMAIL_URL=https://mail.example.com
   JUSTMAIL_ACCESS_CLIENT_ID=replace-with-client-id
   JUSTMAIL_ACCESS_CLIENT_SECRET=replace-with-client-secret
   ```

4. From the repository root, install dependencies and run a bounded first batch.

   ```sh
   npm ci
   chmod 600 .env.imap
   node --env-file=.env.imap scripts/imap-sync.mjs --limit 25
   ```

For a recurring incremental run, use the same command under your scheduler, with a persistent working directory. The default limit is 100 messages per run and can be set from 1 to 1,000. Backfill starts at the lowest available UID; repeat until the reported remaining count reaches zero. Subsequent runs process only new UIDs. New arrivals after the scan starts are picked up on the next run.

Set `JUSTMAIL_MAILBOX` to a configured IMAP + SMTP mailbox ID to route imports and show sync status in the web app. Without it, the connector retains the original behavior of importing into the default mailbox. For a second account or folder, use a separate environment file and `--state .justmail/second-folder.json`. This connector imports into the JustMail inbox. It does not mirror remote folders, flags or deletions. Displayed receipt time is the time the message was imported; the original dates and headers remain in its MIME download.

## Checkpoints and recovery

- The default checkpoint is `.justmail/imap.json`. It stores the IMAP UIDVALIDITY and last acknowledged UID, bound to the source and JustMail origin. Keep it on a persistent disk. Never share one checkpoint across different accounts, folders or instances.
- The connector advances the checkpoint only after JustMail confirms import or reports that the exact MIME bytes already exist. If the API is unavailable, fix connectivity or credentials and run the command again. A retry after a lost response uses the same MIME bytes.
- If UIDVALIDITY changes, confirm the selected account and folder, then run once with `--reset` to rescan under its new UID numbering. Exact MIME duplicates are deduplicated. Remove `--reset` from subsequent scheduled runs.
- If a message lacks a usable From address, set `IMAP_FALLBACK_FROM` to a valid address for imported envelope metadata. Its original MIME stays intact. Messages larger than the current 10 MiB import limit stop the run at that UID. Move such mail outside the selected folder if you want synchronization to continue and retain the original separately.
- Concurrent runs against the same checkpoint are rejected. If a crash leaves a `.lock` directory beside the checkpoint, remove the empty lock directory after verifying the connector has stopped.

The connector logs counts and failed UIDs. Store app passwords and Access credentials in your scheduler's secret storage or a private environment file. For local development, `JUSTMAIL_URL=http://127.0.0.1:8787` targets the local-only Worker without service credentials.
