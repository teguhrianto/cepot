export interface SetupAnswers {
  botToken: string;
  ownerId: string;
  helperIds: string;
}

export interface SetupPlan {
  secrets: Record<string, string>;
  webhookPath: string;
}

const BOT_TOKEN = /^\d+:[A-Za-z0-9_-]{30,}$/;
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

  const webhookPathSecret = randomToken();
  return {
    secrets: {
      TELEGRAM_BOT_TOKEN: botToken,
      TELEGRAM_WEBHOOK_SECRET: randomToken(),
      WEBHOOK_PATH_SECRET: webhookPathSecret,
      OWNER_TELEGRAM_ID: ownerId,
      HELPER_TELEGRAM_IDS: helpers.join(","),
    },
    webhookPath: `/telegram/${webhookPathSecret}`,
  };
}
