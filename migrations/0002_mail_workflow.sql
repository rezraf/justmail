CREATE VIRTUAL TABLE message_search USING fts5(
  body, content='messages', content_rowid='rowid', tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER message_search_insert AFTER INSERT ON messages BEGIN
  INSERT INTO message_search(rowid, body) VALUES (new.rowid, new.body);
END;
CREATE TRIGGER message_search_delete AFTER DELETE ON messages BEGIN
  INSERT INTO message_search(message_search, rowid, body) VALUES ('delete', old.rowid, old.body);
END;
CREATE TRIGGER message_search_update AFTER UPDATE OF body ON messages BEGIN
  INSERT INTO message_search(message_search, rowid, body) VALUES ('delete', old.rowid, old.body);
  INSERT INTO message_search(rowid, body) VALUES (new.rowid, new.body);
END;
INSERT INTO message_search(message_search) VALUES ('rebuild');

CREATE TABLE thread_links (
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  reference TEXT NOT NULL,
  PRIMARY KEY (message_id, reference)
);
CREATE INDEX thread_links_reference ON thread_links(reference, message_id);
INSERT INTO thread_links (message_id, reference)
SELECT id, internet_id FROM messages WHERE internet_id IS NOT NULL;
INSERT INTO thread_links (message_id, reference)
SELECT id, 'local:' || id FROM messages;

CREATE TABLE drafts (
  id TEXT PRIMARY KEY,
  recipient TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  reply_to TEXT REFERENCES messages(id) ON DELETE SET NULL,
  revision INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX drafts_recent ON drafts(updated_at DESC, id DESC);
