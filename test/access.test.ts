import { describe, it, expect } from "vitest";
import { checkAccess } from "../src/security/access";
import { timingSafeEqual } from "../src/security/timing-safe";
import type { CepotConfig } from "../src/config";
import type { ParsedUpdate } from "../src/telegram/types";

const config: CepotConfig = {
  telegramToken: "t",
  webhookSecretToken: "h",
  webhookPathSecret: "p",
  ownerId: 111,
  helperIds: [222],
  telegramApiBase: "http://telegram.invalid",
  providerKeys: {},
  allowPaidModels: false,
  openRouterDailyCap: 50,
  pack: "general",
  language: "id",
};

function text(fromId: number, chatType: "private" | "group" = "private"): ParsedUpdate {
  return { kind: "text", updateId: 1, chatId: fromId, chatType, fromId, messageId: 1, text: "halo" };
}

describe("checkAccess", () => {
  it("allows the owner in a private chat", () => expect(checkAccess(text(111), config)).toBe("allow"));
  it("allows a helper in a private chat", () => expect(checkAccess(text(222), config)).toBe("allow"));
  it("ignores strangers", () => expect(checkAccess(text(999), config)).toBe("ignore"));
  it("ignores the owner in a group", () => expect(checkAccess(text(111, "group"), config)).toBe("ignore"));
  it("ignores ignored updates", () => expect(checkAccess({ kind: "ignored", updateId: 1 }, config)).toBe("ignore"));
  it("allows the owner's unsupported messages so they get the polite reply", () => {
    const photo: ParsedUpdate = { kind: "unsupported", updateId: 1, chatId: 111, chatType: "private", fromId: 111, messageId: 1 };
    expect(checkAccess(photo, config)).toBe("allow");
  });
  it("applies the text rules to buttons", () => {
    const button = (fromId: number, chatType: "private" | "group" = "private"): ParsedUpdate => ({
      kind: "button", updateId: 1, chatId: fromId, chatType, fromId, messageId: 1, callbackQueryId: "q", data: "ap:1:y",
    });
    expect(checkAccess(button(111), config)).toBe("allow");
    expect(checkAccess(button(222), config)).toBe("allow");
    expect(checkAccess(button(999), config)).toBe("ignore");
    expect(checkAccess(button(111, "group"), config)).toBe("ignore");
  });
});

describe("timingSafeEqual", () => {
  it("is true for equal strings", () => expect(timingSafeEqual("hdr-secret", "hdr-secret")).toBe(true));
  it("is false for different strings of equal length", () => expect(timingSafeEqual("aaaa", "aaab")).toBe(false));
  it("is false for different lengths", () => expect(timingSafeEqual("abc", "abcd")).toBe(false));
});
