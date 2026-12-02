import { Agent } from "agents";
import { runMigrations } from "../db/migrations";
import type { ParsedUpdate } from "../telegram/types";
import { COPY } from "./copy";
import { createDeps, type AgentDeps } from "./deps";

const DAY_MS = 86_400_000;
const PROCESSED_UPDATE_RETENTION_MS = 7 * DAY_MS;

/** One instance per deployment ("main"). Holds all state in its SQLite storage. */
export class CepotAgent extends Agent<Env> {
  /** Assigned by tests; otherwise built from env on first use. */
  deps?: AgentDeps;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    runMigrations(ctx.storage.sql);
  }

  private get d(): AgentDeps {
    return (this.deps ??= createDeps(this.env));
  }

  async onStart(): Promise<void> {
    await this.scheduleEvery(DAY_MS / 1000, "cleanup");
  }

  /** Called by the Worker for every allowed update. Skips updates already seen. */
  async receiveUpdate(update: ParsedUpdate): Promise<"queued" | "duplicate"> {
    const inserted = this.ctx.storage.sql.exec(
      "INSERT OR IGNORE INTO processed_updates (update_id, received_at) VALUES (?, ?)",
      update.updateId,
      this.d.now(),
    ).rowsWritten;
    if (inserted === 0) return "duplicate";
    await this.queue("handleTurn", update);
    return "queued";
  }

  /** Queued turn. Throws on Telegram errors so the SDK queue retries. */
  async handleTurn(update: ParsedUpdate): Promise<void> {
    if (update.kind === "ignored") return;
    const sql = this.ctx.storage.sql;
    const state = sql
      .exec<{ replied_at: number | null }>("SELECT replied_at FROM processed_updates WHERE update_id = ?", update.updateId)
      .toArray()[0];
    if (state?.replied_at != null) return;

    if (update.kind === "unsupported") {
      await this.d.telegram.sendMessage(update.chatId, COPY.unsupported);
    } else {
      const alreadyStored =
        sql.exec("SELECT 1 FROM messages WHERE update_id = ? AND role = 'user'", update.updateId).toArray().length > 0;
      if (!alreadyStored) this.storeMessage(update.chatId, "user", update.text, update.updateId);
      await this.d.telegram.sendChatAction(update.chatId, "typing");
      const reply = await this.d.reply(update);
      await this.d.telegram.sendMessage(update.chatId, reply);
      this.storeMessage(update.chatId, "assistant", reply, update.updateId);
    }

    sql.exec("UPDATE processed_updates SET replied_at = ? WHERE update_id = ?", this.d.now(), update.updateId);
  }

  /** Daily: forget update IDs older than 7 days (Telegram never retries that late). */
  async cleanup(): Promise<void> {
    this.ctx.storage.sql.exec(
      "DELETE FROM processed_updates WHERE received_at < ?",
      this.d.now() - PROCESSED_UPDATE_RETENTION_MS,
    );
  }

  private storeMessage(chatId: number, role: "user" | "assistant", text: string, updateId: number): void {
    this.ctx.storage.sql.exec(
      "INSERT INTO messages (chat_id, role, text, update_id, created_at) VALUES (?, ?, ?, ?, ?)",
      chatId,
      role,
      text,
      updateId,
      this.d.now(),
    );
  }
}
