ALTER TABLE messages ADD COLUMN mailbox_id TEXT NOT NULL DEFAULT 'default';
CREATE INDEX messages_mailbox_folder_time ON messages(mailbox_id, folder, received_at DESC, id DESC);

ALTER TABLE drafts ADD COLUMN mailbox_id TEXT NOT NULL DEFAULT 'default';
ALTER TABLE drafts ADD COLUMN sender TEXT;
CREATE INDEX drafts_mailbox_recent ON drafts(mailbox_id, updated_at DESC, id DESC);

CREATE TABLE imap_status (
  mailbox_id TEXT PRIMARY KEY,
  state TEXT NOT NULL CHECK (state IN ('completed', 'failed')),
  imported INTEGER NOT NULL,
  existing INTEGER NOT NULL,
  remaining INTEGER NOT NULL,
  checked_at INTEGER NOT NULL
);
