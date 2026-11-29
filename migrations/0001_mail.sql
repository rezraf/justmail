CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  direction TEXT NOT NULL CHECK (direction IN ('received', 'sent')),
  folder TEXT NOT NULL CHECK (folder IN ('inbox', 'sent', 'archive', 'trash')),
  sender TEXT NOT NULL,
  recipient TEXT NOT NULL,
  reply_to TEXT,
  internet_id TEXT,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  preview TEXT NOT NULL,
  search_text TEXT NOT NULL,
  attachments TEXT NOT NULL DEFAULT '[]',
  received_at INTEGER NOT NULL,
  is_read INTEGER NOT NULL DEFAULT 0 CHECK (is_read IN (0, 1))
);
CREATE INDEX messages_folder_time ON messages(folder, received_at DESC, id DESC);

CREATE TABLE submissions (
  id TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'accepted')),
  provider_id TEXT
);

CREATE TABLE push_subscriptions (
  endpoint TEXT PRIMARY KEY,
  keys TEXT NOT NULL
);
