export interface CepotConfig {
  telegramToken: string;
  webhookSecretToken: string;
  webhookPathSecret: string;
  ownerId: number;
  helperIds: number[];
  telegramApiBase: string;
}

/** A missing or malformed setting. The message names the variable, never its value. */
export class ConfigError extends Error {
  constructor(readonly variable: string) {
    super(`missing or invalid config variable ${variable}`);
    this.name = "ConfigError";
  }
}

const TELEGRAM_ID = /^\d{1,15}$/;
const DEFAULT_TELEGRAM_API_BASE = "https://api.telegram.org";

function requiredString(env: Record<string, unknown>, name: string): string {
  const value = env[name];
  if (typeof value !== "string" || value.trim() === "") throw new ConfigError(name);
  return value.trim();
}

function telegramId(raw: string, variable: string): number {
  if (!TELEGRAM_ID.test(raw)) throw new ConfigError(variable);
  return Number(raw);
}

export function parseConfig(env: Record<string, unknown>): CepotConfig {
  const helpersRaw = env.HELPER_TELEGRAM_IDS;
  const helperIds =
    typeof helpersRaw === "string"
      ? helpersRaw
          .split(",")
          .map((id) => id.trim())
          .filter((id) => id !== "")
          .map((id) => telegramId(id, "HELPER_TELEGRAM_IDS"))
      : [];

  const apiBase = env.TELEGRAM_API_BASE;

  return {
    telegramToken: requiredString(env, "TELEGRAM_BOT_TOKEN"),
    webhookSecretToken: requiredString(env, "TELEGRAM_WEBHOOK_SECRET"),
    webhookPathSecret: requiredString(env, "WEBHOOK_PATH_SECRET"),
    ownerId: telegramId(requiredString(env, "OWNER_TELEGRAM_ID"), "OWNER_TELEGRAM_ID"),
    helperIds,
    telegramApiBase: typeof apiBase === "string" && apiBase.trim() !== "" ? apiBase.trim() : DEFAULT_TELEGRAM_API_BASE,
  };
}
