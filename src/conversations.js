const internetId = /<[!-;=?A-~]+@[!-;=?A-~]+>/g;

export function mailReferences(...headers) {
  const links = [];
  for (const value of headers) {
    for (const [reference] of (value ?? '').matchAll(internetId)) {
      if (reference.length <= 500) links.push(reference);
      if (links.length === 100) return [...new Set(links)];
    }
  }
  return [...new Set(links)];
}

export function linkReferences(db, id, references) {
  return db.prepare(`
    INSERT INTO thread_links (message_id, reference) SELECT ?, value FROM json_each(?) WHERE true
    ON CONFLICT DO NOTHING
  `).bind(id, JSON.stringify(references));
}

export function searchPhrase(query) {
  const words = query.match(/[\p{L}\p{N}\p{M}]+/gu);
  return '"' + (words?.join(' ') ?? '') + '"';
}
