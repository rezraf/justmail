import { readFile, readdir } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';

export async function createTestDatabase(t) {
  const database = new DatabaseSync(':memory:');
  t.after(() => database.close());
  const migrations = new URL('../../../migrations/', import.meta.url);
  for (const name of (await readdir(migrations)).sort()) database.exec(await readFile(new URL(name, migrations), 'utf8'));

  function prepare(sql, params = []) {
    const query = database.prepare(sql);
    return {
      bind: (...args) => prepare(sql, args),
      first: async () => query.get(...params),
      run: async () => ({ meta: query.run(...params), results: [] }),
      all: async () => ({ results: query.all(...params) }),
    };
  }
  return {
    prepare,
    async batch(statements) {
      database.exec('BEGIN');
      try {
        const rows = [];
        for (const statement of statements) rows.push(await statement.all());
        database.exec('COMMIT');
        return rows;
      } catch (error) {
        database.exec('ROLLBACK');
        throw error;
      }
    },
  };
}
