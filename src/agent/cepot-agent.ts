import { Agent } from "agents";
import { runMigrations } from "../db/migrations";
import { TelegramApiError } from "../telegram/client";
import { htmlToPlain, splitMessage } from "../telegram/format";
import type { ParsedUpdate, TextUpdate } from "../telegram/types";
import { COPY } from "./copy";
import { createDeps, type AgentDeps } from "./deps";
import { SubrequestBudget } from "../runtime/budget";

const DAY_MS = 86_400_000;
const PROCESSED_UPDATE_RETENTION_MS = 7 * DAY_MS;

/** One instance per deployment ("main"). Holds all state in its SQLite storage. */
export class CepotAgent extends Agent<Env> {
  /** Assigned by tests; otherwise built from env on first use. */
  deps?: AgentDeps;

  /** Outbound subrequests spent in the current invocation; reset at each alarm, where queued work runs. */
  readonly budget = new SubrequestBudget();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    runMigrations(ctx.storage);
  }

  private get d(): AgentDeps {
    return (this.deps ??= createDeps(this.env));
  }

  async alarm(): Promise<void> {
    this.budget.reset();
    return super.alarm();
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

  /**
   * Queued turn. The reply is generated once and stored before sending; parts already sent are
   * counted, so a retry resumes where it stopped. A Telegram 429 reschedules the turn after
   * `retry_after`; other Telegram errors are thrown so the SDK queue retries.
   */
  async handleTurn(update: ParsedUpdate): Promise<void> {
    // Button presses are routed to the paused turn they belong to by a later task.
    if (update.kind === "ignored" || update.kind === "button") return;
    const sql = this.ctx.storage.sql;
    const progress = sql
      .exec<{ replied_at: number | null; sent_chunks: number }>(
        "SELECT replied_at, sent_chunks FROM processed_updates WHERE update_id = ?",
        update.updateId,
      )
      .toArray()[0];
    if (progress?.replied_at != null) return;

    const reply = update.kind === "unsupported" ? COPY.unsupported : await this.replyFor(update);
    const chunks = splitMessage(reply);
    for (let i = progress?.sent_chunks ?? 0; i < chunks.length; i++) {
      try {
        await this.d.telegram.sendMessage(update.chatId, chunks[i]!);
      } catch (err) {
        if (err instanceof TelegramApiError && err.retryAfter !== undefined) {
          await this.schedule(err.retryAfter + 1, "handleTurn", update);
          return;
        }
        throw err;
      }
      sql.exec("UPDATE processed_updates SET sent_chunks = ? WHERE update_id = ?", i + 1, update.updateId);
    }

    sql.exec("UPDATE processed_updates SET replied_at = ? WHERE update_id = ?", this.d.now(), update.updateId);
  }

  /** Stores the user message and returns the reply's HTML, generating it only if no earlier attempt did. */
  private async replyFor(update: TextUpdate): Promise<string> {
    this.storeMessage(update.chatId, "user", update.text, update.updateId);
    const stored = this.ctx.storage.sql
      .exec<{ html: string }>("SELECT html FROM messages WHERE update_id = ? AND role = 'assistant'", update.updateId)
      .toArray()[0];
    if (stored) return stored.html;
    // Cosmetic: a failed typing indicator must not cost the reply.
    await this.d.telegram.sendChatAction(update.chatId, "typing").catch(() => {});
    const html = await this.d.reply(update);
    this.storeMessage(update.chatId, "assistant", htmlToPlain(html), update.updateId, html);
    return html;
  }

  /** Daily: forget update IDs older than 7 days (Telegram never retries that late). */
  async cleanup(): Promise<void> {
    this.ctx.storage.sql.exec(
      "DELETE FROM processed_updates WHERE received_at < ?",
      this.d.now() - PROCESSED_UPDATE_RETENTION_MS,
    );
  }

  /** `text` is plain text as seen; `html` is kept for assistant replies only. */
  private storeMessage(
    chatId: number,
    role: "user" | "assistant",
    text: string,
    updateId: number,
    html: string | null = null,
  ): void {
    // UNIQUE (update_id, role): a retried turn never stores the same message twice.
    this.ctx.storage.sql.exec(
      "INSERT OR IGNORE INTO messages (chat_id, role, text, html, update_id, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      chatId,
      role,
      text,
      html,
      updateId,
      this.d.now(),
    );
  }
}
