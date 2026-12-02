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
});
