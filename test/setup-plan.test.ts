import { describe, it, expect } from "vitest";
import { buildSetupPlan } from "../scripts/setup-plan";

const TOKEN = "123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw";
let counter = 0;
const randomToken = () => `rand-${counter++}`;

describe("buildSetupPlan", () => {
  it("builds the five secrets and the webhook path", () => {
    const plan = buildSetupPlan({ botToken: TOKEN, ownerId: "111", helperIds: " 222 , 333" }, randomToken);
    expect(Object.keys(plan.secrets).sort()).toEqual([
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
    expect(() => buildSetupPlan({ botToken: TOKEN, ownerId: "x", helperIds: "" }, randomToken)).not.toThrow(TOKEN);
  });
});
