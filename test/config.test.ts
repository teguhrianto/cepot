import { describe, it, expect } from "vitest";
import { ConfigError, parseConfig } from "../src/config";

const valid = {
  TELEGRAM_BOT_TOKEN: "123:secret-bot-token",
  TELEGRAM_WEBHOOK_SECRET: "hdr-secret",
  WEBHOOK_PATH_SECRET: "path-secret",
  OWNER_TELEGRAM_ID: "111",
  HELPER_TELEGRAM_IDS: "222",
};

function errorOf(fn: () => unknown): ConfigError {
  try {
    fn();
  } catch (e) {
    return e as ConfigError;
  }
  throw new Error("expected parseConfig to throw");
}

describe("parseConfig", () => {
  it("parses owner and helper IDs as numbers", () => {
    const config = parseConfig(valid);
    expect(config.ownerId).toBe(111);
    expect(config.helperIds).toEqual([222]);
  });

  it("trims helper IDs and drops empty entries", () => {
    expect(parseConfig({ ...valid, HELPER_TELEGRAM_IDS: " 222, 333 ," }).helperIds).toEqual([222, 333]);
  });

  it("treats missing helpers as none", () => {
    const { HELPER_TELEGRAM_IDS: _, ...noHelpers } = valid;
    expect(parseConfig(noHelpers).helperIds).toEqual([]);
  });

  it("fails closed when the owner ID is missing", () => {
    const { OWNER_TELEGRAM_ID: _, ...noOwner } = valid;
    const err = errorOf(() => parseConfig(noOwner));
    expect(err).toBeInstanceOf(ConfigError);
    expect(err.variable).toBe("OWNER_TELEGRAM_ID");
  });

  it("rejects a non-numeric owner ID", () => {
    expect(errorOf(() => parseConfig({ ...valid, OWNER_TELEGRAM_ID: "abc" }))).toBeInstanceOf(ConfigError);
  });

  it("rejects a malformed helper ID", () => {
    const err = errorOf(() => parseConfig({ ...valid, HELPER_TELEGRAM_IDS: "222,12x" }));
    expect(err).toBeInstanceOf(ConfigError);
    expect(err.variable).toBe("HELPER_TELEGRAM_IDS");
  });

  it("never puts secret values in the error message", () => {
    const err = errorOf(() => parseConfig({ ...valid, OWNER_TELEGRAM_ID: "" }));
    expect(err.message).not.toContain(valid.TELEGRAM_BOT_TOKEN);
  });

  it("defaults the Telegram API base", () => {
    expect(parseConfig(valid).telegramApiBase).toBe("https://api.telegram.org");
  });

  it("has no provider keys, no paid models and a cap of 50 by default", () => {
    const config = parseConfig(valid);
    expect(config.providerKeys).toEqual({ googleFree: true });
    expect(config.allowPaidModels).toBe(false);
    expect(config.openRouterDailyCap).toBe(50);
  });

  it("reads provider keys and treats empty strings as absent", () => {
    const config = parseConfig({
      ...valid,
      OPENROUTER_API_KEY: "sk-or-x",
      ANTHROPIC_API_KEY: "sk-ant-x",
      OPENAI_API_KEY: "",
      GEMINI_API_KEY: "g-x",
    });
    expect(config.providerKeys).toEqual({ openrouter: "sk-or-x", anthropic: "sk-ant-x", google: "g-x", googleFree: true });
  });

  it("reads the groq and nvidia keys", () => {
    const config = parseConfig({ ...valid, GROQ_API_KEY: "gsk_x", NVIDIA_NIM_API_KEY: "nv-x" });
    expect(config.providerKeys.groq).toBe("gsk_x");
    expect(config.providerKeys.nvidia).toBe("nv-x");
  });

  it("defaults googleFree to true and honours GEMINI_FREE=false", () => {
    expect(parseConfig(valid).providerKeys.googleFree).toBe(true);
    expect(parseConfig({ ...valid, GEMINI_FREE: "true" }).providerKeys.googleFree).toBe(true);
    expect(parseConfig({ ...valid, GEMINI_FREE: "false" }).providerKeys.googleFree).toBe(false);
  });

  it("reads an OpenAI-compatible endpoint, not free unless said so", () => {
    const base = { ...valid, OPENAI_COMPATIBLE_BASE_URL: "https://llm.example/v1" };
    expect(parseConfig(base).providerKeys.openaiCompatible).toEqual({ baseURL: "https://llm.example/v1", free: false });
    expect(
      parseConfig({ ...base, OPENAI_COMPATIBLE_API_KEY: "k", OPENAI_COMPATIBLE_FREE: "true" }).providerKeys.openaiCompatible,
    ).toEqual({ baseURL: "https://llm.example/v1", apiKey: "k", free: true });
  });

  it("allows paid models only when ALLOW_PAID_MODELS is exactly true", () => {
    expect(parseConfig({ ...valid, ALLOW_PAID_MODELS: "true" }).allowPaidModels).toBe(true);
    expect(parseConfig({ ...valid, ALLOW_PAID_MODELS: "yes" }).allowPaidModels).toBe(false);
  });

  it("reads the OpenRouter daily cap and rejects a malformed one", () => {
    expect(parseConfig({ ...valid, OPENROUTER_DAILY_CAP: "1000" }).openRouterDailyCap).toBe(1000);
    const err = errorOf(() => parseConfig({ ...valid, OPENROUTER_DAILY_CAP: "abc" }));
    expect(err).toBeInstanceOf(ConfigError);
    expect(err.variable).toBe("OPENROUTER_DAILY_CAP");
  });

  it("defaults the pack to general", () => {
    expect(parseConfig(valid).pack).toBe("general");
  });

  it("reads the umroh-consultant pack", () => {
    expect(parseConfig({ ...valid, CEPOT_PACK: "umroh-consultant" }).pack).toBe("umroh-consultant");
  });

  it("rejects an unknown pack, naming CEPOT_PACK", () => {
    const err = errorOf(() => parseConfig({ ...valid, CEPOT_PACK: "nope" }));
    expect(err).toBeInstanceOf(ConfigError);
    expect(err.variable).toBe("CEPOT_PACK");
  });

  it("defaults the language to en", () => {
    expect(parseConfig(valid).language).toBe("en");
  });

  it("reads the Indonesian language", () => {
    expect(parseConfig({ ...valid, CEPOT_LANGUAGE: "id" }).language).toBe("id");
  });

  it("rejects an unknown language, naming CEPOT_LANGUAGE", () => {
    const err = errorOf(() => parseConfig({ ...valid, CEPOT_LANGUAGE: "fr" }));
    expect(err).toBeInstanceOf(ConfigError);
    expect(err.variable).toBe("CEPOT_LANGUAGE");
  });
});
