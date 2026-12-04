import { Agent } from "agents";
import { parseConfig, type CepotConfig } from "../config";
import { runMigrations } from "../db/migrations";
import { HistoryStore } from "../history/store";
import { MemoryStore } from "../memory/store";
import { findBudgetExhausted } from "../models/errors";
import { UsageStore } from "../models/usage";
import { SubrequestBudget } from "../runtime/budget";
import { TelegramApiError, type InlineButton } from "../telegram/client";
import { splitMessage } from "../telegram/format";
import { toTelegramHtml } from "../telegram/markdown";
import type { ParsedUpdate } from "../telegram/types";
import { handleCommand, type CommandContext, type CommandResult } from "./commands";
import { COPY } from "./copy";
import { createDeps, type AgentDeps } from "./deps";
import { InteractionStore } from "./interactions";
import { TURN_START_RESERVE, TurnRunner, type RunOutcome } from "./runner";

const DAY_MS = 86_400_000;
const PROCESSED_UPDATE_RETENTION_MS = 7 * DAY_MS;
const WIB_OFFSET_MS = 7 * 3_600_000;
/**
 * Seconds before deferred work continues. A scheduled job runs in a later alarm invocation (the SDK
 * picks the due jobs when an alarm starts), and every alarm starts with a fresh subrequest budget.
 */
export const DEFER_SECONDS = 2;
/** After a reply, queue the rolling summary once the chat has more unsummarized messages than this. */
const SUMMARY_TRIGGER = 30;

/** The update a turn answers, and who sent it where. */
export interface TurnRef {
  updateId: number;
  chatId: number;
  fromId: number;
}

/**
 * The payload of a scheduled `continueTurn`. `text` is there when the update may have no run yet
 * (deferred before it started, or a command whose reply couldn't be sent), so it can be started.
 * Without it, the update's saved run is continued.
 */
export interface ContinuePayload extends TurnRef {
  text?: string;
}

/** One instance per deployment ("main"). Holds all state in its SQLite storage. */
export class CepotAgent extends Agent<Env> {
  /** Assigned by tests; otherwise built from env on first use. */
  deps?: AgentDeps;

  /** Outbound subrequests spent in the current invocation; reset at each alarm, where queued work runs. */
  readonly budget = new SubrequestBudget();

  /** Updates this isolate is working on right now (see `exclusive`). */
  private readonly busy = new Set<number>();
  private inFlightAlarms = 0;
  private config?: CepotConfig;
  private readonly memory: MemoryStore;
  private readonly history: HistoryStore;
  private readonly interactions: InteractionStore;
  private readonly usage: UsageStore;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    runMigrations(ctx.storage);
    const sql = ctx.storage.sql;
    const now = () => this.d.now();
    this.memory = new MemoryStore(sql, now);
    this.history = new HistoryStore(sql);
    this.interactions = new InteractionStore(sql, now);
    this.usage = new UsageStore(sql, now);
  }

  private get d(): AgentDeps {
    return (this.deps ??= createDeps(this.env, this.budget, this.ctx.storage.sql));
  }

  private get cfg(): CepotConfig {
    return (this.config ??= parseConfig(this.env as unknown as Record<string, unknown>));
  }

  /**
   * Overlapping alarm invocations share this isolate and its budget, so only the first of several
   * concurrent alarms resets it; a later one would wipe the spend of work still running. `finally`
   * always runs in the isolate, and an isolate's death resets the field, so the worst case is
   * over-counting, which only causes extra deferrals.
   */
  async alarm(): Promise<void> {
    if (this.inFlightAlarms++ === 0) this.budget.reset();
    try {
      return await super.alarm();
    } finally {
      this.inFlightAlarms--;
    }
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
   * Queued turn for a new message: an open question or approval in the chat is superseded, then a
   * command is answered in code, or the model runs the turn step by step. Every step is idempotent
   * (stored messages, the saved run, sent parts), so a retry picks up where an attempt stopped.
   * A Telegram 429 or a spent budget schedules `continueTurn`; other errors are thrown so the SDK
   * queue retries.
   */
  async handleTurn(update: ParsedUpdate): Promise<void> {
    // Button presses are routed to the paused turn they belong to by a later task.
    if (update.kind === "ignored" || update.kind === "button") return;
    const { updateId, chatId, fromId } = update;
    const turn: ContinuePayload = { updateId, chatId, fromId, text: update.kind === "text" ? update.text : undefined };
    const onBusy = () =>
      update.kind === "unsupported"
        ? this.schedule(DEFER_SECONDS, "handleTurn", update)
        : this.schedule(DEFER_SECONDS, "continueTurn", turn);
    await this.exclusive(updateId, onBusy, async () => {
      if (this.isReplied(updateId)) return;
      if (update.kind === "unsupported") {
        // Not a turn: an open question stays answerable. A retry comes back here.
        await this.orLater(
          updateId,
          async () => {
            await this.sendTracked(update, COPY.unsupported);
            this.markReplied(updateId);
          },
          (seconds) => this.schedule(seconds, "handleTurn", update),
        );
        return;
      }
      this.interactions.supersedeOpen(chatId);
      await this.orLater(updateId, () => this.runTurn(turn), (seconds) => this.schedule(seconds, "continueTurn", turn));
    });
  }

  /**
   * Scheduled: continues a turn in a fresh invocation. Starts it when it never started, continues its
   * saved run otherwise, and finishes a send that stopped part-way.
   */
  async continueTurn(p: ContinuePayload): Promise<void> {
    await this.exclusive(p.updateId, () => this.schedule(DEFER_SECONDS, "continueTurn", p), async () => {
      if (this.isReplied(p.updateId)) return;
      await this.orLater(p.updateId, () => this.runTurn(p), (seconds) => this.schedule(seconds, "continueTurn", p));
    });
  }

  /** Queued after a reply once the chat has more than SUMMARY_TRIGGER unsummarized messages. Task 16 fills it in. */
  async summarize(_p: { chatId: number }): Promise<void> {}

  /** Daily: forget update IDs older than 7 days (Telegram never retries that late). */
  async cleanup(): Promise<void> {
    this.ctx.storage.sql.exec(
      "DELETE FROM processed_updates WHERE received_at < ?",
      this.d.now() - PROCESSED_UPDATE_RETENTION_MS,
    );
  }

  /** A command, or the model turn: started when the update has no run yet, otherwise continued. */
  private async runTurn(p: ContinuePayload): Promise<void> {
    if (p.text !== undefined) {
      const command = handleCommand(p.text, this.commandContext(p));
      if (command) return this.deliverCommand(p, command);
    }

    let outcome: RunOutcome;
    if (this.hasRun(p.updateId)) {
      outcome = await this.runner().resume(p.updateId);
    } else if (p.text === undefined) {
      // Unreachable: only runs that exist are continued without their text. Throw, so the SDK's retry or drop is loud.
      throw new Error(`cepot: update ${p.updateId} has no turn run to continue`);
    } else {
      this.storeMessage(p.chatId, "user", p.text, p.updateId);
      if (!this.budget.canAfford(TURN_START_RESERVE)) return this.defer(p);
      // Cosmetic: a failed typing indicator must not cost the reply.
      await this.d.telegram.sendChatAction(p.chatId, "typing").catch(() => {});
      outcome = await this.runner().start({ updateId: p.updateId, chatId: p.chatId, fromId: p.fromId, text: p.text });
    }
    await this.deliverOutcome(p, outcome);
  }

  /**
   * Sends what a run came to. Shared by new messages, continuations and button presses.
   * - reply: stores the reply once (Markdown as text, the sent HTML as html), sends it, marks the
   *   update replied, then queues the rolling summary if the chat needs one.
   * - paused: the question or approval is already on screen; the button press continues the turn.
   * - deferred: the run continues in a fresh invocation.
   * - failed: one quota or busy message with the error code; the update is marked replied, so
   *   nothing retries it.
   */
  private async deliverOutcome(ctx: TurnRef, outcome: RunOutcome): Promise<void> {
    switch (outcome.kind) {
      case "paused":
        return;
      case "deferred":
        return this.defer({ updateId: ctx.updateId, chatId: ctx.chatId, fromId: ctx.fromId });
      case "failed": {
        console.error(`cepot: update ${ctx.updateId} answered with a failure message [${outcome.errorCode}]`);
        const html = outcome.allQuota ? COPY.quotaExhausted(outcome.errorCode) : COPY.modelsBusy(outcome.errorCode);
        await this.sendTracked(ctx, html);
        this.markReplied(ctx.updateId);
        return;
      }
      case "reply": {
        await this.sendTracked(ctx, this.storeReply(ctx, outcome.markdown));
        this.markReplied(ctx.updateId);
        if (this.history.unsummarizedCount(ctx.chatId) > SUMMARY_TRIGGER) {
          // A stable id: a burst of replies queues one summary per chat, not one each.
          await this.queue("summarize", { chatId: ctx.chatId }, { id: `summarize:${ctx.chatId}` });
        }
        return;
      }
    }
  }

  /** Sends a command's reply. An approval gets a new interaction and Ya/Batal buttons that carry its id. */
  private async deliverCommand(ctx: TurnRef, result: NonNullable<CommandResult>): Promise<void> {
    let buttons = result.buttons;
    let interactionId: number | null = null;
    if (result.interaction) {
      const interaction = this.interactions.create(result.interaction);
      interactionId = interaction.id;
      const approve = isResetChat(result.interaction.payload) ? COPY.approveReset : COPY.approveForget;
      buttons = [
        [
          { text: approve, data: `ap:${interaction.id}:y` },
          { text: COPY.cancel, data: `ap:${interaction.id}:n` },
        ],
      ];
    }
    const messageId = (await this.sendTracked(ctx, result.html, buttons)).at(-1);
    if (interactionId !== null && messageId !== undefined) this.interactions.setMessageId(interactionId, messageId);
    this.markReplied(ctx.updateId);
  }

  /**
   * The reply's HTML. The first attempt stores it with the assistant message; later attempts re-send
   * exactly what was stored. The OpenRouter quota warning is checked (which marks the day warned)
   * only on that first attempt, so it is sent once.
   */
  private storeReply(ctx: TurnRef, markdown: string): string {
    const stored = this.ctx.storage.sql
      .exec<{ html: string | null }>("SELECT html FROM messages WHERE update_id = ? AND role = 'assistant'", ctx.updateId)
      .toArray()[0];
    if (stored?.html != null) return stored.html;
    let html = toTelegramHtml(markdown);
    if (this.usage.shouldWarnOpenRouter(this.cfg.openRouterDailyCap)) html += `\n\n${COPY.quotaWarning}`;
    this.storeMessage(ctx.chatId, "assistant", markdown, ctx.updateId, html);
    return html;
  }

  /**
   * Sends `html` in Telegram-sized parts and counts the parts sent, so a retry resumes after the
   * last part that went out. Buttons go on the last part. Resolves the last part's message ids.
   */
  private async sendTracked(ctx: TurnRef, html: string, buttons?: InlineButton[][]): Promise<number[]> {
    const sql = this.ctx.storage.sql;
    const progress = sql
      .exec<{ sent_chunks: number }>("SELECT sent_chunks FROM processed_updates WHERE update_id = ?", ctx.updateId)
      .toArray()[0];
    const chunks = splitMessage(html);
    let ids: number[] = [];
    for (let i = Number(progress?.sent_chunks ?? 0); i < chunks.length; i++) {
      ids = await this.d.telegram.sendMessage(ctx.chatId, chunks[i]!, i === chunks.length - 1 ? buttons : undefined);
      sql.exec("UPDATE processed_updates SET sent_chunks = ? WHERE update_id = ?", i + 1, ctx.updateId);
    }
    return ids;
  }

  private async defer(p: ContinuePayload): Promise<void> {
    console.log(`cepot: update ${p.updateId} deferred to a fresh invocation in ${DEFER_SECONDS}s (subrequest budget)`);
    await this.schedule(DEFER_SECONDS, "continueTurn", p);
  }

  /**
   * Runs `work`. When Telegram asks to wait (429) or this invocation is out of subrequests, `later`
   * schedules a fresh attempt instead. Any other error propagates, so the SDK queue retries it (a few
   * times, then drops the job).
   */
  private async orLater(
    updateId: number,
    work: () => Promise<void>,
    later: (seconds: number) => Promise<unknown>,
  ): Promise<void> {
    try {
      await work();
    } catch (err) {
      let seconds: number;
      let why: string;
      if (err instanceof TelegramApiError && err.retryAfter !== undefined) {
        seconds = err.retryAfter + 1;
        why = "Telegram retry_after";
      } else if (findBudgetExhausted(err)) {
        seconds = DEFER_SECONDS;
        why = "subrequest budget";
      } else {
        throw err;
      }
      console.log(`cepot: update ${updateId} continues in a fresh invocation in ${seconds}s (${why})`);
      await later(seconds);
    }
  }

  /**
   * Runs `work` for an update unless this isolate is already working on it. The SDK runs queued and
   * scheduled jobs one at a time, but overlapping alarm invocations can dispatch a second job for the
   * same update while the first awaits a model or Telegram. The second stops here; the first finishes
   * the turn or schedules its own continuation. Skipping (not waiting) means a stuck update can never
   * hold up the jobs behind it.
   *
   * The SDK counts the skipped job as done and deletes it, which would also drop the first run's own
   * safety net (its retry is lost if it then fails with a plain error, or the isolate resets). So the
   * skipped run leaves a durable follow-up (`onBusy`). The follow-up ends the chain by itself: it is a
   * no-op once the update is replied, it only resumes a saved run (and sends nothing for a paused
   * one), and it schedules another follow-up only while the update is still busy here.
   */
  private async exclusive(updateId: number, onBusy: () => Promise<unknown>, work: () => Promise<void>): Promise<void> {
    if (this.busy.has(updateId)) {
      console.warn(`cepot: update ${updateId} is already being handled; leaving a follow-up for the overlapping run`);
      await onBusy();
      return;
    }
    this.busy.add(updateId);
    try {
      await work();
    } finally {
      this.busy.delete(updateId);
    }
  }

  private runner(): TurnRunner {
    return new TurnRunner({
      sql: this.ctx.storage.sql,
      router: this.d.router,
      budget: this.budget,
      telegram: this.d.telegram,
      memory: this.memory,
      history: this.history,
      interactions: this.interactions,
      now: () => this.d.now(),
      // The person's calendar day, in WIB.
      today: () => new Date(this.d.now() + WIB_OFFSET_MS).toISOString().slice(0, 10),
    });
  }

  private commandContext(t: TurnRef): CommandContext {
    return {
      chatId: t.chatId,
      fromId: t.fromId,
      isOwner: t.fromId === this.cfg.ownerId,
      memory: this.memory,
      history: this.history,
      usage: this.usage,
      settings: this.ctx.storage.sql,
      config: this.cfg,
    };
  }

  private isReplied(updateId: number): boolean {
    const row = this.ctx.storage.sql
      .exec<{ replied_at: number | null }>("SELECT replied_at FROM processed_updates WHERE update_id = ?", updateId)
      .toArray()[0];
    return row?.replied_at != null;
  }

  private markReplied(updateId: number): void {
    this.ctx.storage.sql.exec("UPDATE processed_updates SET replied_at = ? WHERE update_id = ?", this.d.now(), updateId);
  }

  private hasRun(updateId: number): boolean {
    return this.ctx.storage.sql.exec("SELECT 1 FROM turn_runs WHERE update_id = ?", updateId).toArray().length > 0;
  }

  /** `text` is plain text as seen (the model's Markdown for replies); `html` is kept for assistant replies only. */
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

function isResetChat(payload: unknown): boolean {
  return typeof payload === "object" && payload !== null && (payload as { action?: unknown }).action === "reset_chat";
}
