/** Who a memory belongs to: the whole business, or one Telegram user. */
export type MemoryScope = "workspace" | `user:${number}`;

export interface Memory {
  id: number;
  scope: MemoryScope;
  kind: "fact" | "preference";
  text: string;
  updatedAt: number;
}

type MemoryRow = { id: number; scope: string; kind: string; text: string; updated_at: number };

const COLUMNS = "m.id, m.scope, m.kind, m.text, m.updated_at";
/** A live memory is neither soft-deleted nor replaced by a newer version. */
const LIVE = "m.deleted_at IS NULL AND m.superseded_by IS NULL";

function toMemory(r: MemoryRow): Memory {
  return {
    id: Number(r.id),
    scope: r.scope as MemoryScope,
    kind: r.kind as Memory["kind"],
    text: r.text,
    updatedAt: Number(r.updated_at),
  };
}

/**
 * Turn free text into a safe FTS5 MATCH string: words of 2+ letters/digits, each quoted, OR-joined.
 * Splitting on letters and digits drops quotes and every FTS operator character, and quoting makes
 * the words NEAR, AND, OR and NOT plain terms. Null when no usable word remains.
 */
export function ftsQuery(text: string): string | null {
  const words = text.match(/[\p{L}\p{N}]{2,}/gu);
  if (!words) return null;
  return words.map((w) => `"${w}"`).join(" OR ");
}

/**
 * Long-term facts and preferences in `memories`. An update inserts a new row and points the old one at it
 * (`superseded_by`); forgetting sets `deleted_at`. The FTS triggers keep indexing such rows, so every
 * read here filters on LIVE instead of trusting the index.
 */
export class MemoryStore {
  constructor(
    private readonly sql: SqlStorage,
    private readonly now: () => number,
  ) {}

  remember(scope: MemoryScope, kind: Memory["kind"], text: string): Memory {
    const now = this.now();
    const row = this.sql
      .exec<{ id: number }>(
        "INSERT INTO memories (scope, kind, text, created_at, updated_at) VALUES (?, ?, ?, ?, ?) RETURNING id",
        scope,
        kind,
        text,
        now,
        now,
      )
      .one();
    return { id: Number(row.id), scope, kind, text, updatedAt: now };
  }

  /** Replace a live memory with a new version. Returns the new memory, or null if the id is missing, deleted or superseded. */
  update(id: number, text: string): Memory | null {
    const old = this.get(id);
    if (!old) return null;
    const created = this.remember(old.scope, old.kind, text);
    this.sql.exec("UPDATE memories SET superseded_by = ? WHERE id = ?", created.id, id);
    return created;
  }

  /** Soft delete. False if there is no live memory with that id. */
  forget(id: number): boolean {
    const res = this.sql.exec(
      "UPDATE memories SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL AND superseded_by IS NULL",
      this.now(),
      id,
    );
    return res.rowsWritten > 0;
  }

  get(id: number): Memory | null {
    const row = this.sql
      .exec<MemoryRow>(`SELECT ${COLUMNS} FROM memories m WHERE m.id = ? AND ${LIVE}`, id)
      .toArray()[0];
    return row ? toMemory(row) : null;
  }

  /** Best matches first by bm25 (lower is better). Never throws on odd input. */
  search(query: string, scopes: MemoryScope[], limit = 8): Memory[] {
    const match = ftsQuery(query);
    if (match === null || scopes.length === 0) return [];
    return this.sql
      .exec<MemoryRow>(
        `SELECT ${COLUMNS} FROM memories_fts
         JOIN memories m ON m.id = memories_fts.rowid
         WHERE memories_fts MATCH ? AND ${LIVE} AND m.scope IN (${placeholders(scopes)})
         ORDER BY bm25(memories_fts), m.id
         LIMIT ?`,
        match,
        ...scopes,
        limit,
      )
      .toArray()
      .map(toMemory);
  }

  recentPreferences(scopes: MemoryScope[], limit = 4): Memory[] {
    return this.newest(scopes, limit, "AND m.kind = 'preference'");
  }

  list(scopes: MemoryScope[], limit = 30): Memory[] {
    return this.newest(scopes, limit, "");
  }

  private newest(scopes: MemoryScope[], limit: number, extra: string): Memory[] {
    if (scopes.length === 0) return [];
    return this.sql
      .exec<MemoryRow>(
        `SELECT ${COLUMNS} FROM memories m
         WHERE ${LIVE} AND m.scope IN (${placeholders(scopes)}) ${extra}
         ORDER BY m.updated_at DESC, m.id DESC
         LIMIT ?`,
        ...scopes,
        limit,
      )
      .toArray()
      .map(toMemory);
  }
}

function placeholders(items: unknown[]): string {
  return items.map(() => "?").join(", ");
}
