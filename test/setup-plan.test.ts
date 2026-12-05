import { describe, it, expect } from "vitest";
import { buildSetupPlan, deployFailureHint, findWorkersDevUrl, parseMenuChoice } from "../scripts/setup-plan";

describe("deploy output helpers", () => {
  it("finds the workers.dev URL in wrangler's deploy output", () => {
    const out = "Uploaded cepot (3.1 sec)\nDeployed cepot triggers (0.5 sec)\n  https://cepot.rina.workers.dev\nCurrent Version ID: x";
    expect(findWorkersDevUrl(out)).toBe("https://cepot.rina.workers.dev");
    expect(findWorkersDevUrl("no url here")).toBeNull();
  });

  it("explains how to fix a missing workers.dev subdomain on a new account", () => {
    const out = "✘ [ERROR] You need to register a workers.dev subdomain before publishing to workers.dev";
    const hint = deployFailureHint(out);
    expect(hint).toMatch(/workers\.dev subdomain/);
    expect(hint).toMatch(/Workers & Pages/);
    expect(hint).toMatch(/npm run setup/);
  });

  it("gives no hint for unrelated failures", () => {
    expect(deployFailureHint("✘ [ERROR] Some other problem")).toBeNull();
  });
});

describe("parseMenuChoice", () => {
  it("returns the 1-based index for a valid number", () => {
    expect(parseMenuChoice("2", 3)).toBe(2);
    expect(parseMenuChoice(" 1 ", 3)).toBe(1);
  });

  it("falls back to the default index on empty input", () => {
    expect(parseMenuChoice("", 3)).toBe(1);
    expect(parseMenuChoice("   ", 3, 2)).toBe(2);
  });

  it("rejects non-numeric input", () => {
    expect(() => parseMenuChoice("x", 3)).toThrow(/number between 1 and 3/);
  });

  it("rejects a number outside the range", () => {
    expect(() => parseMenuChoice("0", 3)).toThrow(/number between 1 and 3/);
    expect(() => parseMenuChoice("4", 3)).toThrow(/number between 1 and 3/);
  });
});

const TOKEN = "123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw";
let counter = 0;
const randomToken = () => `rand-${counter++}`;

describe("buildSetupPlan", () => {
  it("builds the secrets and the webhook path", () => {
    const plan = buildSetupPlan({ botToken: TOKEN, ownerId: "111", helperIds: " 222 , 333" }, randomToken);
    expect(Object.keys(plan.secrets).sort()).toEqual([
      "CEPOT_LANGUAGE",
      "CEPOT_PACK",
      "HELPER_TELEGRAM_IDS",
      "OWNER_TELEGRAM_ID",
      "TELEGRAM_BOT_TOKEN",
      "TELEGRAM_WEBHOOK_SECRET",
      "WEBHOOK_PATH_SECRET",
    ]);
    expect(plan.webhookPath).toBe(`/telegram/${plan.secrets.WEBHOOK_PATH_SECRET}`);
    expect(plan.secrets.HELPER_TELEGRAM_IDS).toBe("222,333");
    expect(plan.secrets.TELEGRAM_WEBHOOK_SECRET).not.toBe(plan.secrets.WEBHOOK_PATH_SECRET);
  });

  it("rejects a malformed bot token, naming the field", () => {
    expect(() => buildSetupPlan({ botToken: "nope", ownerId: "111", helperIds: "" }, randomToken)).toThrow(/bot token/i);
  });

  it("rejects a malformed owner ID", () => {
    expect(() => buildSetupPlan({ botToken: TOKEN, ownerId: "@rina", helperIds: "" }, randomToken)).toThrow(/owner/i);
  });

  it("rejects a malformed helper ID", () => {
    expect(() => buildSetupPlan({ botToken: TOKEN, ownerId: "111", helperIds: "222,x" }, randomToken)).toThrow(/helper/i);
  });

  it("allows no helpers", () => {
    expect(buildSetupPlan({ botToken: TOKEN, ownerId: "111", helperIds: "  " }, randomToken).secrets.HELPER_TELEGRAM_IDS).toBe("");
  });

  it("never puts the bot token in an error message", () => {
    const almostToken = "123456789:tooShortToBeReal";
    let message = "";
    try {
      buildSetupPlan({ botToken: almostToken, ownerId: "111", helperIds: "" }, randomToken);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/bot token/i);
    expect(message).not.toContain(almostToken);
  });

  it("includes the OpenRouter key only when given", () => {
    const base = { botToken: TOKEN, ownerId: "111", helperIds: "" };
    expect(buildSetupPlan({ ...base, openRouterKey: " sk-or-v1-abc " }, randomToken).secrets.OPENROUTER_API_KEY).toBe("sk-or-v1-abc");
    expect(buildSetupPlan(base, randomToken).secrets).not.toHaveProperty("OPENROUTER_API_KEY");
    expect(buildSetupPlan({ ...base, openRouterKey: "  " }, randomToken).secrets).not.toHaveProperty("OPENROUTER_API_KEY");
  });

  it("rejects an OpenRouter key without the sk-or- prefix, without echoing it", () => {
    let message = "";
    try {
      buildSetupPlan({ botToken: TOKEN, ownerId: "111", helperIds: "", openRouterKey: "abc-secret" }, randomToken);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/OpenRouter/);
    expect(message).not.toContain("abc-secret");
  });

  it("includes the Gemini, Groq, and NVIDIA keys only when given", () => {
    const base = { botToken: TOKEN, ownerId: "111", helperIds: "" };
    const plan = buildSetupPlan({ ...base, groqKey: "gsk_x" }, () => "rand");
    expect(plan.secrets.GROQ_API_KEY).toBe("gsk_x");
    expect(plan.secrets.NVIDIA_NIM_API_KEY).toBeUndefined();
    expect(plan.secrets.GEMINI_API_KEY).toBeUndefined();
    expect(buildSetupPlan({ ...base, geminiKey: " AIza-x ", nvidiaKey: "nvapi-x" }, () => "rand").secrets).toMatchObject({
      GEMINI_API_KEY: "AIza-x",
      NVIDIA_NIM_API_KEY: "nvapi-x",
    });
    expect(buildSetupPlan({ ...base, geminiKey: "  ", groqKey: "", nvidiaKey: " " }, () => "rand").secrets).not.toHaveProperty(
      "GEMINI_API_KEY",
    );
  });

  it("defaults the pack to general and the language to en", () => {
    const plan = buildSetupPlan({ botToken: TOKEN, ownerId: "111", helperIds: "" }, randomToken);
    expect(plan.secrets.CEPOT_PACK).toBe("general");
    expect(plan.secrets.CEPOT_LANGUAGE).toBe("en");
  });

  it("accepts the umroh-consultant pack and the Indonesian language", () => {
    const plan = buildSetupPlan(
      { botToken: TOKEN, ownerId: "111", helperIds: "", pack: "umroh-consultant", language: "id" },
      randomToken,
    );
    expect(plan.secrets.CEPOT_PACK).toBe("umroh-consultant");
    expect(plan.secrets.CEPOT_LANGUAGE).toBe("id");
  });

  it("rejects an unknown pack, listing the choices", () => {
    expect(() =>
      buildSetupPlan({ botToken: TOKEN, ownerId: "111", helperIds: "", pack: "nope" }, randomToken),
    ).toThrow(/general, umroh-consultant/);
  });

  it("rejects an unknown language, listing the choices", () => {
    expect(() =>
      buildSetupPlan({ botToken: TOKEN, ownerId: "111", helperIds: "", language: "fr" }, randomToken),
    ).toThrow(/en, id/);
  });
});
