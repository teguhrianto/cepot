import type { MockLanguageModelV4 } from "ai/test";
import type { CepotAgent } from "../../src/agent/cepot-agent";
import type { ModelFactory } from "../../src/models/providers";
import { ModelRouter } from "../../src/models/router";
import { parseModelSpec, type ModelSpec, type RoleModels } from "../../src/models/specs";
import { UsageStore } from "../../src/models/usage";
import { TelegramApiError, type InlineButton, type TelegramClient } from "../../src/telegram/client";
import type { ParsedUpdate } from "../../src/telegram/types";
import { scriptedModel, type ScriptedStep } from "./fake-model";

/** OWNER_TELEGRAM_ID in test/wrangler.test.jsonc. Tests talk to Cepot in the owner's private chat. */
export const OWNER = 111;
export const NOW = Date.UTC(2026, 11, 3, 10, 0, 0);
export const SPEC = parseModelSpec("workers-ai/@cf/scripted");
export const ONE_SPEC: RoleModels = { chat: [SPEC], writing: [SPEC], background: [SPEC] };

export interface Sent {
  chatId: number;
  html: string;
  buttons?: InlineButton[][];
}

export interface FakeTelegramOptions {
  /** 1-based sendMessage call numbers that throw `error` instead of sending. */
  fail?: number[];
  error?: () => Error;
  /** sendChatAction always throws. */
  typingFails?: boolean;
  /** Runs before every sendMessage, e.g. to spend budget the way the counting fetch does. */
  beforeSend?: () => void;
}

/** Records every message sent. Message ids are 1000 + the sendMessage call number. */
export function fakeTelegram({ fail = [], error, typingFails = false, beforeSend }: FakeTelegramOptions = {}) {
  const sent: Sent[] = [];
  let calls = 0;
  const telegram: TelegramClient = {
    async sendMessage(chatId, html, buttons) {
      beforeSend?.();
      calls++;
      if (fail.includes(calls)) throw error?.() ?? new TelegramApiError("sendMessage", 500, "Internal Server Error");
      sent.push(buttons === undefined ? { chatId, html } : { chatId, html, buttons });
      return [1000 + calls];
    },
    async answerCallbackQuery() {},
    async editMessageText() {},
    async sendChatAction() {
      if (typingFails) throw new TelegramApiError("sendChatAction", 500, "Internal Server Error");
    },
    async setWebhook() {},
  };
  return { telegram, sent };
}

export function textUpdate(updateId: number, text = "halo", fromId = OWNER): Extract<ParsedUpdate, { kind: "text" }> {
  return { kind: "text", updateId, chatId: fromId, chatType: "private", fromId, messageId: updateId, text };
}

/**
 * Records the update as received, like receiveUpdate, but without queueing it, so a test that
 * calls handleTurn itself isn't raced by the alarm that runs the queue.
 */
export function received(state: DurableObjectState, updateId: number): void {
  state.storage.sql.exec("INSERT INTO processed_updates (update_id, received_at) VALUES (?, ?)", updateId, NOW);
}

export interface HarnessOptions {
  /** A model script, or a ready model. Defaults to a model that throws if it is ever called. */
  model?: ScriptedStep[] | MockLanguageModelV4;
  /** Defaults to SPEC for every role. A function is read on every model step. */
  roles?: RoleModels | (() => RoleModels);
  /** Called with every spec the router asks the factory for. */
  onModel?: (spec: ModelSpec) => void;
  /** Replaces the one-model factory, e.g. to give each spec its own model. */
  factory?: ModelFactory;
  telegram?: ReturnType<typeof fakeTelegram>;
}

/** Wires fake Telegram and a router over one scripted model into the agent, as tests do instead of createDeps. */
export function useFakes(agent: CepotAgent, state: DurableObjectState, opts: HarnessOptions = {}) {
  const model = opts.model === undefined || Array.isArray(opts.model) ? scriptedModel(opts.model ?? []) : opts.model;
  const tg = opts.telegram ?? fakeTelegram();
  const usage = new UsageStore(state.storage.sql, () => NOW);
  const router = new ModelRouter({
    factory: (spec) => {
      opts.onModel?.(spec);
      return opts.factory ? opts.factory(spec) : model;
    },
    roles: opts.roles ?? ONE_SPEC,
    budget: agent.budget,
    usage,
  });
  agent.deps = { telegram: tg.telegram, router, now: () => NOW };
  return { model, sent: tg.sent, calls: () => model.doGenerateCalls.length, sql: state.storage.sql };
}

/** Like the counting fetch: every model call spends `n` subrequests first (and throws when it can't). */
export function spending(agent: CepotAgent, n: number | (() => number), model: MockLanguageModelV4): MockLanguageModelV4 {
  const inner = model.doGenerate;
  model.doGenerate = async (options) => {
    agent.budget.take(typeof n === "number" ? n : n());
    return inner(options);
  };
  return model;
}

export function count(state: DurableObjectState, query: string, ...args: SqlStorageValue[]): number {
  return Number(state.storage.sql.exec<{ n: number }>(query, ...args).one().n);
}

export function repliedAt(state: DurableObjectState, updateId: number): number | null {
  const row = state.storage.sql
    .exec<{ replied_at: number | null }>("SELECT replied_at FROM processed_updates WHERE update_id = ?", updateId)
    .toArray()[0];
  return row?.replied_at ?? null;
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
