import { parseConfig } from "../config";
import { createTelegramClient, type TelegramClient } from "../telegram/client";
import type { TextUpdate } from "../telegram/types";
import { COPY } from "./copy";

/** Everything the agent talks to outside its own storage. Tests swap this out. */
export interface AgentDeps {
  telegram: TelegramClient;
  /** M1: echo. Plan 2 replaces this with the model router. */
  reply(update: TextUpdate): Promise<string>;
  /** Milliseconds since the epoch. */
  now(): number;
}

export function createDeps(env: Env): AgentDeps {
  const config = parseConfig(env as unknown as Record<string, unknown>);
  return {
    telegram: createTelegramClient(config.telegramToken, config.telegramApiBase),
    reply: async (update) => COPY.echo(update.text),
    now: () => Date.now(),
  };
}
