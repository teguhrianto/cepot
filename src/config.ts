import { DEFAULT_PACK, isPackName, type PackName } from "./packs/names";
import { DEFAULT_LANGUAGE, isLanguage, type Language } from "./language";

export interface ProviderKeys {
  openrouter?: string;
  anthropic?: string;
  openai?: string;
  google?: string;
  groq?: string;
  nvidia?: string;
  /** GEMINI_FREE !== "false". Defaults to true when unset. */
  googleFree?: boolean;
  openaiCompatible?: { baseURL: string; apiKey?: string; free: boolean };
}

export interface CepotConfig {
  telegramToken: string;
  webhookSecretToken: string;
  webhookPathSecret: string;
  ownerId: number;
  helperIds: number[];
  telegramApiBase: string;
  providerKeys: ProviderKeys;
  /** ALLOW_PAID_MODELS === "true". Paid providers stay unused otherwise. */
  allowPaidModels: boolean;
  /** Free OpenRouter requests per day: 50, or 1000 after a purchase of $10 or more. */
  openRouterDailyCap: number;
  /** The bundled pack that shapes skills, onboarding and persona. */
  pack: PackName;
  /** The language the bot's own messages use. */
  language: Language;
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
const DEFAULT_OPENROUTER_DAILY_CAP = 50;

function requiredString(env: Record<string, unknown>, name: string): string {
  const value = env[name];
  if (typeof value !== "string" || value.trim() === "") throw new ConfigError(name);
  return value.trim();
}

/** A trimmed non-empty string, or undefined. An empty string counts as absent. */
function optionalString(env: Record<string, unknown>, name: string): string | undefined {
  const value = env[name];
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

function dailyCap(env: Record<string, unknown>): number {
  const raw = optionalString(env, "OPENROUTER_DAILY_CAP");
  if (raw === undefined) return DEFAULT_OPENROUTER_DAILY_CAP;
  if (!/^\d{1,9}$/.test(raw)) throw new ConfigError("OPENROUTER_DAILY_CAP");
  return Number(raw);
}

function packName(env: Record<string, unknown>): PackName {
  const raw = optionalString(env, "CEPOT_PACK");
  if (raw === undefined) return DEFAULT_PACK;
  if (!isPackName(raw)) throw new ConfigError("CEPOT_PACK");
  return raw;
}

function language(env: Record<string, unknown>): Language {
  const raw = optionalString(env, "CEPOT_LANGUAGE");
  if (raw === undefined) return DEFAULT_LANGUAGE;
  if (!isLanguage(raw)) throw new ConfigError("CEPOT_LANGUAGE");
  return raw;
}

function providerKeys(env: Record<string, unknown>): ProviderKeys {
  const keys: ProviderKeys = {};
  const openrouter = optionalString(env, "OPENROUTER_API_KEY");
  const anthropic = optionalString(env, "ANTHROPIC_API_KEY");
  const openai = optionalString(env, "OPENAI_API_KEY");
  const google = optionalString(env, "GEMINI_API_KEY");
  const groq = optionalString(env, "GROQ_API_KEY");
  const nvidia = optionalString(env, "NVIDIA_NIM_API_KEY");
  if (openrouter) keys.openrouter = openrouter;
  if (anthropic) keys.anthropic = anthropic;
  if (openai) keys.openai = openai;
  if (google) keys.google = google;
  if (groq) keys.groq = groq;
  if (nvidia) keys.nvidia = nvidia;
  keys.googleFree = optionalString(env, "GEMINI_FREE") !== "false";

  const baseURL = optionalString(env, "OPENAI_COMPATIBLE_BASE_URL");
  if (baseURL) {
    const apiKey = optionalString(env, "OPENAI_COMPATIBLE_API_KEY");
    keys.openaiCompatible = {
      baseURL,
      ...(apiKey ? { apiKey } : {}),
      free: optionalString(env, "OPENAI_COMPATIBLE_FREE") === "true",
    };
  }
  return keys;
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
    providerKeys: providerKeys(env),
    allowPaidModels: optionalString(env, "ALLOW_PAID_MODELS") === "true",
    openRouterDailyCap: dailyCap(env),
    pack: packName(env),
    language: language(env),
  };
}
