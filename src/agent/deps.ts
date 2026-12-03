import { parseConfig } from "../config";
import { createModelFactory } from "../models/providers";
import { ModelRouter } from "../models/router";
import { UsageStore } from "../models/usage";
import { countingAi, countingFetch, type SubrequestBudget } from "../runtime/budget";
import { createTelegramClient, type TelegramClient } from "../telegram/client";
import { currentRoleModels } from "./commands";

/** Everything the agent talks to outside its own storage. Tests swap this out. */
export interface AgentDeps {
  telegram: TelegramClient;
  router: ModelRouter;
  /** Milliseconds since the epoch. */
  now(): number;
}

/**
 * Real dependencies. Every Telegram and provider request goes through the counting fetch, and every
 * Workers AI call through the counting binding, so all of them spend `budget`. The router reads the
 * role lists from settings on every model step, so `/model` applies from the next turn on.
 */
export function createDeps(env: Env, budget: SubrequestBudget, sql: SqlStorage): AgentDeps {
  const config = parseConfig(env as unknown as Record<string, unknown>);
  const now = () => Date.now();
  const fetch = countingFetch(budget);
  // The binding always exists in production; the test environment has none.
  const ai = (env as Partial<Env>).AI;
  return {
    telegram: createTelegramClient(config.telegramToken, config.telegramApiBase, fetch),
    router: new ModelRouter({
      factory: createModelFactory(config, { fetch, ai: ai ? countingAi(budget, ai) : undefined }),
      roles: () => currentRoleModels(sql, config),
      budget,
      usage: new UsageStore(sql, now),
    }),
    now,
  };
}
