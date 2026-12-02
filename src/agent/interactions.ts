import { createHash } from "node:crypto";

/** A question or approval shown with Telegram buttons, waiting for the person to press one. */
export interface Interaction {
  id: number;
  kind: "approval" | "question";
  chatId: number;
  fromId: number;
  /** The paused turn to resume with the answer (null for a command's approval). */
  runUpdateId: number | null;
  toolCallId: string | null;
  payload: unknown;
  messageId: number | null;
  createdAt: number;
  resolvedAt: number | null;
  resolution: string | null;
}

type InteractionRow = {
  id: number;
  kind: string;
  chat_id: number;
  from_id: number;
  run_update_id: number | null;
  tool_call_id: string | null;
  payload_json: string;
  message_id: number | null;
  created_at: number;
  resolved_at: number | null;
  resolution: string | null;
};

const COLUMNS =
  "id, kind, chat_id, from_id, run_update_id, tool_call_id, payload_json, message_id, created_at, resolved_at, resolution";

/** JSON with object keys sorted at every level, so equal payloads always serialize (and hash) the same. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v !== null && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

const nullableNumber = (v: number | null): number | null => (v === null ? null : Number(v));

function toInteraction(r: InteractionRow): Interaction {
  return {
    id: Number(r.id),
    kind: r.kind as Interaction["kind"],
    chatId: Number(r.chat_id),
    fromId: Number(r.from_id),
    runUpdateId: nullableNumber(r.run_update_id),
    toolCallId: r.tool_call_id,
    payload: JSON.parse(r.payload_json) as unknown,
    messageId: nullableNumber(r.message_id),
    createdAt: Number(r.created_at),
    resolvedAt: nullableNumber(r.resolved_at),
    resolution: r.resolution,
  };
}

/** Pending button interactions (`pending_interactions`). Each one resolves at most once. */
export class InteractionStore {
  constructor(
    private readonly sql: SqlStorage,
    private readonly now: () => number,
  ) {}

  /** Stores the payload as canonical JSON with its sha-256, which `verifyHash` checks later. */
  create(i: Omit<Interaction, "id" | "createdAt" | "resolvedAt" | "resolution" | "messageId">): Interaction {
    const json = canonicalJson(i.payload);
    const createdAt = this.now();
    const row = this.sql
      .exec<{ id: number }>(
        `INSERT INTO pending_interactions
           (kind, chat_id, from_id, run_update_id, tool_call_id, payload_json, payload_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
        i.kind,
        i.chatId,
        i.fromId,
        i.runUpdateId,
        i.toolCallId,
        json,
        sha256Hex(json),
        createdAt,
      )
      .one();
    return {
      ...i,
      payload: JSON.parse(json) as unknown,
      id: Number(row.id),
      messageId: null,
      createdAt,
      resolvedAt: null,
      resolution: null,
    };
  }

  setMessageId(id: number, messageId: number): void {
    this.sql.exec("UPDATE pending_interactions SET message_id = ? WHERE id = ?", messageId, id);
  }

  get(id: number): Interaction | null {
    const row = this.sql.exec<InteractionRow>(`SELECT ${COLUMNS} FROM pending_interactions WHERE id = ?`, id).toArray()[0];
    return row ? toInteraction(row) : null;
  }

  /** The newest unresolved interaction for one tool call of a paused turn, if any. */
  findOpen(runUpdateId: number, toolCallId: string): Interaction | null {
    const row = this.sql
      .exec<InteractionRow>(
        `SELECT ${COLUMNS} FROM pending_interactions
         WHERE run_update_id = ? AND tool_call_id = ? AND resolved_at IS NULL
         ORDER BY id DESC LIMIT 1`,
        runUpdateId,
        toolCallId,
      )
      .toArray()[0];
    return row ? toInteraction(row) : null;
  }

  /** Marks the interaction resolved. False if it is missing or already resolved (a double tap). */
  resolve(id: number, resolution: string): boolean {
    return (
      this.sql
        .exec(
          "UPDATE pending_interactions SET resolved_at = ?, resolution = ? WHERE id = ? AND resolved_at IS NULL RETURNING id",
          this.now(),
          resolution,
          id,
        )
        .toArray().length > 0
    );
  }

  /** Resolves every open interaction in the chat as "superseded" (a new message replaces them). Returns how many. */
  supersedeOpen(chatId: number): number {
    return this.sql
      .exec(
        `UPDATE pending_interactions SET resolved_at = ?, resolution = 'superseded'
         WHERE chat_id = ? AND resolved_at IS NULL RETURNING id`,
        this.now(),
        chatId,
      )
      .toArray().length;
  }

  /** True when `i.payload` still matches the hash stored at creation. */
  verifyHash(i: Interaction): boolean {
    const row = this.sql
      .exec<{ payload_hash: string }>("SELECT payload_hash FROM pending_interactions WHERE id = ?", i.id)
      .toArray()[0];
    return row !== undefined && row.payload_hash === sha256Hex(canonicalJson(i.payload));
  }
}
