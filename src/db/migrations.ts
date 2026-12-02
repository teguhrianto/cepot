/** MIGRATIONS[i] upgrades the schema from version i to version i + 1. Never edit a shipped entry; append. */
export const MIGRATIONS: string[] = [
  `CREATE TABLE processed_updates (
     update_id INTEGER PRIMARY KEY,
     received_at INTEGER NOT NULL,
     replied_at INTEGER,
     sent_chunks INTEGER NOT NULL DEFAULT 0
   );
   CREATE TABLE messages (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     chat_id INTEGER NOT NULL,
     role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
     text TEXT NOT NULL, -- plain text as the person saw it (model history)
     html TEXT,          -- assistant only: exact Telegram HTML, for re-sending
     update_id INTEGER,
     created_at INTEGER NOT NULL,
     UNIQUE (update_id, role)
   );
   CREATE INDEX messages_chat ON messages (chat_id, id);`,
];

/**
 * Brings the schema up to date and returns the resulting version. Safe to call on every start.
 * Each step and its version bump commit together, so a failing step leaves no half-applied schema.
 */
export function runMigrations(storage: DurableObjectStorage, migrations: readonly string[] = MIGRATIONS): number {
  const sql = storage.sql;
  sql.exec("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)");
  const row = sql.exec<{ version: number }>("SELECT version FROM schema_version").toArray()[0];
  let version = row?.version ?? 0;
  if (!row) sql.exec("INSERT INTO schema_version (version) VALUES (0)");
  while (version < migrations.length) {
    const next = version + 1;
    storage.transactionSync(() => {
      sql.exec(migrations[next - 1]!);
      sql.exec("UPDATE schema_version SET version = ?", next);
    });
    version = next;
  }
  return version;
}
