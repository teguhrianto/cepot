/**
 * Interactive setup: `npm run setup`.
 * Deploys the Worker, uploads secrets, registers the Telegram webhook and sends a test message.
 * Never prints secret values.
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { stdin, stdout } from "node:process";
import { createInterface } from "node:readline/promises";
import { createTelegramClient } from "../src/telegram/client";
import { buildSetupPlan, deployFailureHint, findWorkersDevUrl } from "./setup-plan";

/** A failed command, carrying its combined output so callers can explain the failure. */
class CommandError extends Error {
  constructor(
    message: string,
    readonly output: string,
  ) {
    super(message);
  }
}

const TELEGRAM_API = "https://api.telegram.org";
const INSTALLED_MESSAGE = "Cepot sudah terpasang ✅ Coba kirim pesan apa saja.";

/** Runs a command, streaming its output, optionally feeding `input` on stdin. Resolves with stdout+stderr. */
function run(command: string, args: string[], input?: string, echo = true): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { shell: process.platform === "win32" });
    let output = "";
    const collect = (chunk: Buffer) => {
      output += chunk.toString();
      if (echo) stdout.write(chunk);
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0
        ? resolve(output)
        : reject(new CommandError(`${command} ${args.join(" ")} exited with code ${code}`, output)),
    );
    if (input !== undefined) child.stdin.end(input);
    else child.stdin.end();
  });
}

async function main(): Promise<void> {
  console.log(`
Cepot setup
-----------
Before you start:
  1. Run \`npx wrangler login\` once (it opens your browser).
  2. Create a bot with @BotFather on Telegram and copy its token.
  3. From the owner's Telegram account, open your new bot and press Start.
  4. Find numeric user IDs by messaging @userinfobot.
`);

  const rl = createInterface({ input: stdin, output: stdout });
  const answers = {
    botToken: await rl.question("Bot token from @BotFather: "),
    ownerId: await rl.question("Owner's Telegram user ID: "),
    helperIds: await rl.question("Helper user IDs, comma-separated (Enter for none): "),
    openRouterKey: await rl.question("OpenRouter key (Enter to skip; Workers AI works without it): "),
    pack: await rl.question("Pack (general / umroh-consultant, Enter for general): "),
    language: await rl.question("Language (en / id, Enter for en): "),
  };
  rl.close();

  const plan = buildSetupPlan(answers, () => randomBytes(32).toString("base64url"));

  console.log("\n1/4 Deploying the Worker…");
  let deployOutput: string;
  try {
    deployOutput = await run("npx", ["wrangler", "deploy"]);
  } catch (err) {
    const hint = err instanceof CommandError ? deployFailureHint(err.output) : null;
    throw hint ? new Error(`Deploy failed.\n${hint}`) : err;
  }
  const workerUrl = findWorkersDevUrl(deployOutput);
  if (!workerUrl) throw new Error("Couldn't find the workers.dev URL in the deploy output.");

  console.log("\n2/4 Uploading secrets…");
  try {
    // Output is hidden on success to keep the log short. Wrangler prints key names and errors, never values.
    await run("npx", ["wrangler", "secret", "bulk"], JSON.stringify(plan.secrets), false);
  } catch (err) {
    if (err instanceof CommandError) console.error(err.output);
    throw err;
  }

  console.log("3/4 Registering the Telegram webhook…");
  const telegram = createTelegramClient(plan.secrets.TELEGRAM_BOT_TOKEN!, TELEGRAM_API);
  await telegram.setWebhook(workerUrl + plan.webhookPath, plan.secrets.TELEGRAM_WEBHOOK_SECRET!);

  console.log("4/4 Sending a test message to the owner…");
  try {
    await telegram.sendMessage(Number(plan.secrets.OWNER_TELEGRAM_ID), INSTALLED_MESSAGE);
  } catch {
    console.log("   Couldn't message the owner. Open the bot from the owner's account, press Start, then send it any message.");
  }

  const helpers = plan.secrets.HELPER_TELEGRAM_IDS ? plan.secrets.HELPER_TELEGRAM_IDS.split(",").length : 0;
  console.log(`
Done.
  Worker:   ${workerUrl}
  Webhook:  registered (secret path and header set)
  Owner:    ${plan.secrets.OWNER_TELEGRAM_ID}
  Helpers:  ${helpers}
Send your bot a message to try it.`);
}

main().catch((err: unknown) => {
  console.error(`\nSetup failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
