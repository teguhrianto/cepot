import { ftsQuery } from "../memory/store";

export interface StoredMessage {
  id: number;
  role: "user" | "assistant";
  text: string;
  /** The update this message answers or came from; null for messages stored without one. */
  updateId: number | null;
  createdAt: number;
}

type MessageRow = { id: number; role: string; text: string; update_id: number | null; created_at: number };

function toMessage(r: MessageRow): StoredMessage {
  return { id: Number(r.id), role: r.role as StoredMessage["role"], text: r.text,
    updateId: r.update_id === null ? null : Number(r.update_id),
    createdAt: Number(r.created_at) };
}

/** Per-chat message history: recent context, a rolling summary of older messages, and full-text search. */
export class HistoryStore {
  constructor(private readonly sql: SqlStorage) {}

  /** The newest `limit` messages with id > afterId (default all), oldest first. */
  recent(chatId: number, limit: number, afterId = 0): StoredMessage[] {
    return this.sql
      .exec<MessageRow>(
        `SELECT id, role, text, update_id, created_at FROM messages
         WHERE chat_id = ? AND id > ?
         ORDER BY id DESC
         LIMIT ?`,
        chatId,
        afterId,
        limit,
      )
      .toArray()
      .reverse()
      .map(toMessage);
  }

  /** The OLDEST `limit` messages with id > afterId, oldest first. */
  oldestUnsummarized(chatId: number, afterId: number, limit: number): StoredMessage[] {
    return this.sql
      .exec<MessageRow>(
        `SELECT id, role, text, update_id, created_at FROM messages
         WHERE chat_id = ? AND id > ?
         ORDER BY id ASC
         LIMIT ?`,
        chatId,
        afterId,
        limit,
      )
      .toArray()
      .map(toMessage);
  }

  summary(chatId: number): { text: string; throughId: number } | null {
    const row = this.sql
      .exec<{ text: string; through_message_id: number }>(
        "SELECT text, through_message_id FROM summaries WHERE chat_id = ?",
        chatId,
      )
      .toArray()[0];
    return row ? { text: row.text, throughId: Number(row.through_message_id) } : null;
  }

  saveSummary(chatId: number, text: string, throughId: number, now: number): void {
    this.sql.exec(
      `INSERT INTO summaries (chat_id, text, through_message_id, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (chat_id) DO UPDATE SET
         text = excluded.text, through_message_id = excluded.through_message_id, updated_at = excluded.updated_at`,
      chatId,
      text,
      throughId,
      now,
    );
  }

  /** Messages not yet covered by the summary (all of them when there is no summary). */
  unsummarizedCount(chatId: number): number {
    const row = this.sql
      .exec<{ n: number }>(
        `SELECT COUNT(*) AS n FROM messages
         WHERE chat_id = ? AND id > COALESCE((SELECT through_message_id FROM summaries WHERE chat_id = ?), 0)`,
        chatId,
        chatId,
      )
      .one();
    return Number(row.n);
  }

  /**
   * Full-text search within one chat, best match first (ties newest first). `excludeUpdateId` leaves out
   * the messages of that update (the current question). Never throws on odd input.
   */
  search(chatId: number, query: string, limit = 5, excludeUpdateId?: number): StoredMessage[] {
    const match = ftsQuery(query);
    if (match === null) return [];
    return this.sql
      .exec<MessageRow>(
        `SELECT m.id, m.role, m.text, m.update_id, m.created_at FROM messages_fts
         JOIN messages m ON m.id = messages_fts.rowid
         WHERE messages_fts MATCH ? AND m.chat_id = ?
           AND (? IS NULL OR m.update_id IS NULL OR m.update_id <> ?)
         ORDER BY bm25(messages_fts), m.id DESC
         LIMIT ?`,
        match,
        chatId,
        excludeUpdateId ?? null,
        excludeUpdateId ?? null,
        limit,
      )
      .toArray()
      .map(toMessage);
  }

  /** Delete this chat's messages (the FTS trigger de-indexes them) and its summary. */
  clear(chatId: number): void {
    this.sql.exec("DELETE FROM messages WHERE chat_id = ?", chatId);
    this.sql.exec("DELETE FROM summaries WHERE chat_id = ?", chatId);
  }

  /** Delete every chat's messages (the FTS trigger de-indexes them) and every summary. Used when the pack changes. */
  clearAll(): void {
    this.sql.exec("DELETE FROM messages");
    this.sql.exec("DELETE FROM summaries");
  }
}
