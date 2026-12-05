import { DEFAULT_PACK, isPackName, PACK_NAMES } from "../src/packs/names";
import { DEFAULT_LANGUAGE, isLanguage, LANGUAGES } from "../src/language";

export interface SetupAnswers {
  botToken: string;
  ownerId: string;
  helperIds: string;
  /** Optional. Workers AI works without it. */
  openRouterKey?: string;
  /** Optional. Google AI Studio (Gemini) key. */
  geminiKey?: string;
  /** Optional. Groq key. */
  groqKey?: string;
  /** Optional. NVIDIA NIM key. */
  nvidiaKey?: string;
  /** Optional. Defaults to "general". */
  pack?: string;
  /** Optional. Defaults to "en". */
  language?: string;
}

export interface SetupPlan {
  secrets: Record<string, string>;
  webhookPath: string;
}

/** The first workers.dev URL in `wrangler deploy` output, or null. */
export function findWorkersDevUrl(output: string): string | null {
  return output.match(/https:\/\/[a-z0-9.-]+\.workers\.dev/i)?.[0] ?? null;
}

/** A plain-language fix for known `wrangler deploy` failures, or null. */
export function deployFailureHint(output: string): string | null {
  if (/register a workers\.dev subdomain/i.test(output)) {
    return [
      "Your Cloudflare account doesn't have a workers.dev subdomain yet (new accounts don't).",
      "Open the Cloudflare dashboard → Workers & Pages, choose a subdomain once,",
      "then run `npm run setup` again.",
    ].join("\n");
  }
  return null;
}

/**
 * Parses a 1-based numbered-menu choice. Empty input returns `defaultIndex`
 * (also 1-based). Throws a friendly error on non-numeric or out-of-range input
 * so the caller can re-prompt instead of crashing.
 */
export function parseMenuChoice(raw: string, count: number, defaultIndex = 1): number {
  const text = raw.trim();
  if (text === "") return defaultIndex;
  const choice = Number(text);
  if (!Number.isInteger(choice) || choice < 1 || choice > count) {
    throw new Error(`Enter a number between 1 and ${count}.`);
  }
  return choice;
}

const BOT_TOKEN = /^\d+:[A-Za-z0-9_-]{30,}$/;
const OPENROUTER_KEY = /^sk-or-\S+$/;
const TELEGRAM_ID = /^\d{1,15}$/;

/** Validates answers and decides every secret. Pure: the I/O lives in setup.ts. */
export function buildSetupPlan(answers: SetupAnswers, randomToken: () => string): SetupPlan {
  const botToken = answers.botToken.trim();
  if (!BOT_TOKEN.test(botToken)) {
    throw new Error("That bot token doesn't look right. Copy it from @BotFather (it looks like 123456:ABC…).");
  }

  const ownerId = answers.ownerId.trim();
  if (!TELEGRAM_ID.test(ownerId)) {
    throw new Error("The owner ID must be your numeric Telegram user ID (ask @userinfobot).");
  }

  const helpers = answers.helperIds
    .split(",")
    .map((id) => id.trim())
    .filter((id) => id !== "");
  const badHelper = helpers.find((id) => !TELEGRAM_ID.test(id));
  if (badHelper !== undefined) {
    throw new Error(`Helper ID "${badHelper}" must be a numeric Telegram user ID.`);
  }

  const openRouterKey = answers.openRouterKey?.trim() ?? "";
  if (openRouterKey !== "" && !OPENROUTER_KEY.test(openRouterKey)) {
    throw new Error("That OpenRouter key doesn't look right. It should start with sk-or- (leave it blank to skip).");
  }

  const geminiKey = answers.geminiKey?.trim() ?? "";
  const groqKey = answers.groqKey?.trim() ?? "";
  const nvidiaKey = answers.nvidiaKey?.trim() ?? "";

  const packAnswer = answers.pack?.trim() ?? "";
  const pack = packAnswer === "" ? DEFAULT_PACK : packAnswer;
  if (!isPackName(pack)) {
    throw new Error(`Unknown pack "${pack}". Choose one of: ${PACK_NAMES.join(", ")}.`);
  }

  const languageAnswer = answers.language?.trim() ?? "";
  const language = languageAnswer === "" ? DEFAULT_LANGUAGE : languageAnswer;
  if (!isLanguage(language)) {
    throw new Error(`Unknown language "${language}". Choose one of: ${LANGUAGES.join(", ")}.`);
  }

  const webhookPathSecret = randomToken();
  return {
    secrets: {
      TELEGRAM_BOT_TOKEN: botToken,
      TELEGRAM_WEBHOOK_SECRET: randomToken(),
      WEBHOOK_PATH_SECRET: webhookPathSecret,
      OWNER_TELEGRAM_ID: ownerId,
      HELPER_TELEGRAM_IDS: helpers.join(","),
      CEPOT_PACK: pack,
      CEPOT_LANGUAGE: language,
      ...(openRouterKey !== "" ? { OPENROUTER_API_KEY: openRouterKey } : {}),
      ...(geminiKey !== "" ? { GEMINI_API_KEY: geminiKey } : {}),
      ...(groqKey !== "" ? { GROQ_API_KEY: groqKey } : {}),
      ...(nvidiaKey !== "" ? { NVIDIA_NIM_API_KEY: nvidiaKey } : {}),
    },
    webhookPath: `/telegram/${webhookPathSecret}`,
  };
}
