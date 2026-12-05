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
import { DEFAULT_LANGUAGE, LANGUAGES, type Language } from "../src/language";
import { DEFAULT_PACK, PACK_NAMES, type PackName } from "../src/packs/names";
import { buildSetupPlan, deployFailureHint, findWorkersDevUrl, parseMenuChoice } from "./setup-plan";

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

// --- A little colour, so the prompts are easy to scan. No dependency needed. ---
// `brand` is Cèpot's red; accents (borders, numbers, prompts) use it.
const c = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  red: "\x1b[31m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  brand: "\x1b[91m",
};
const paint = (colour: string, text: string): string => `${colour}${text}${c.reset}`;

// --- Menu metadata. Keyed by the value; a missing key falls back to the raw
// value, so adding a pack or language to the source lists just works. ---
const PACK_LABELS: Record<string, string> = {
  general: "General",
  "umroh-consultant": "Umroh Consultant",
};
const PACK_DESCRIPTIONS: Record<string, string> = {
  general: "An everyday assistant that can do a bit of everything.",
  "umroh-consultant": "For an umroh / travel consultant — content ideas, checklists, payment stages.",
};
const LANGUAGE_LABELS: Record<string, string> = {
  en: "English",
  id: "Bahasa Indonesia",
};

interface MenuOption<T extends string> {
  value: T;
  label: string;
  description?: string;
}

function packOptions(): MenuOption<PackName>[] {
  return PACK_NAMES.map((value) => ({
    value,
    label: PACK_LABELS[value] ?? value,
    description: PACK_DESCRIPTIONS[value],
  }));
}

function languageOptions(): MenuOption<Language>[] {
  return LANGUAGES.map((value) => ({
    value,
    label: LANGUAGE_LABELS[value] ?? value,
  }));
}

/** Prints a numbered menu and re-prompts until the person picks a valid number. */
async function select<T extends string>(
  rl: ReturnType<typeof createInterface>,
  title: string,
  options: MenuOption<T>[],
  defaultIndex: number,
): Promise<T> {
  const width = Math.max(...options.map((o) => o.label.length));
  const lines = options.map((option, i) => {
    const number = paint(c.brand, `${i + 1}.`);
    const label = option.label.padEnd(width);
    const marker = i + 1 === defaultIndex ? paint(c.dim, " (default)") : "";
    const description = option.description ? paint(c.dim, `  ${option.description}`) : "";
    return `  ${number} ${label}${marker}${description}`;
  });

  console.log(`\n${paint(c.bold, title)}`);
  console.log(lines.join("\n"));

  const prompt = paint(c.brand, `  Select 1-${options.length} [${defaultIndex}]: `);
  for (;;) {
    const raw = await rl.question(prompt);
    try {
      const index = parseMenuChoice(raw, options.length, defaultIndex);
      return options[index - 1]!.value;
    } catch (err) {
      console.log(paint(c.red, `  ${err instanceof Error ? err.message : String(err)}`));
    }
  }
}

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

function printBanner(): void {
  const glyphs: Record<string, string[]> = {
    C: [" ██████╗", "██╔════╝", "██║     ", "██║     ", "╚██████╗", " ╚═════╝"],
    E: ["███████╗", "██╔════╝", "█████╗  ", "██╔══╝  ", "███████╗", "╚══════╝"],
    P: ["██████╗ ", "██╔══██╗", "██████╔╝", "██╔═══╝ ", "██║     ", "╚═╝     "],
    O: [" ██████╗ ", "██╔═══██╗", "██║   ██║", "██║   ██║", "╚██████╔╝", " ╚═════╝ "],
    T: ["████████╗", "╚══██╔══╝", "   ██║   ", "   ██║   ", "   ██║   ", "   ╚═╝   "],
    "-": ["        ", "        ", "███████╗", "╚══════╝", "        ", "        "],
    A: [" █████╗ ", "██╔══██╗", "███████║", "██╔══██║", "██║  ██║", "╚═╝  ╚═╝"],
    G: [" ██████╗ ", "██╔════╝ ", "██║  ███╗", "██║   ██║", "╚██████╔╝", " ╚═════╝ "],
    N: ["███╗   ██╗", "████╗  ██║", "██╔██╗ ██║", "██║╚██╗██║", "██║ ╚████║", "╚═╝  ╚═══╝"],
  };
  const word = "CEPOT-AGENT";
  console.log();
  for (let row = 0; row < 6; row++) {
    const line = [...word].map((ch) => glyphs[ch]![row]).join(" ");
    console.log(paint(c.brand, `  ${line}`));
  }
  console.log(paint(c.dim, "  Your own AI agent on Telegram — no server, no subscription, $0."));
  console.log();
}

function printChecklist(): void {
  const step = (n: string, text: string) => `  ${paint(c.brand, n)} ${text}`;
  const rule = "─".repeat(52);
  console.log(paint(c.yellow, `  ┌${rule}┐`));
  console.log(paint(c.bold, "  Before you start:"));
  console.log(
    [
      step("1.", "Run " + paint(c.bold, "npx wrangler login") + " once (it opens your browser)."),
      step("2.", "Create a bot with " + paint(c.bold, "@BotFather") + " on Telegram and copy its token."),
      step("3.", "From the owner's Telegram account, open your new bot and press " + paint(c.bold, "Start") + "."),
      step("4.", "Find numeric user IDs by messaging " + paint(c.bold, "@userinfobot") + "."),
      step(
        "5.",
        "Have any provider keys ready (OpenRouter, Gemini, Groq, NVIDIA) — " +
          paint(c.dim, "optional; press Enter to skip."),
      ),
    ].join("\n"),
  );
  console.log(paint(c.yellow, `  └${rule}┘`));
  console.log();
}

async function main(): Promise<void> {
  printBanner();
  printChecklist();

  const rl = createInterface({ input: stdin, output: stdout });

  const botToken = await rl.question(`${paint(c.brand, "?")} Bot token from @BotFather: `);
  const ownerId = await rl.question(`${paint(c.brand, "?")} Owner's Telegram user ID: `);
  const helperIds = await rl.question(
    `${paint(c.brand, "?")} Helper user IDs, comma-separated ${paint(c.dim, "(Enter for none)")}: `,
  );

  console.log(paint(c.bold, "Optional provider keys"));
  console.log(paint(c.dim, "  Press Enter to skip any — the free Workers AI models work without them."));
  const openRouterKey = await rl.question(`${paint(c.brand, "?")} OpenRouter key: `);
  const geminiKey = await rl.question(`${paint(c.brand, "?")} Google AI Studio (Gemini) key: `);
  const groqKey = await rl.question(`${paint(c.brand, "?")} Groq key: `);
  const nvidiaKey = await rl.question(`${paint(c.brand, "?")} NVIDIA NIM key: `);

  const pack = await select(rl, "Choose a pack", packOptions(), PACK_NAMES.indexOf(DEFAULT_PACK) + 1);
  const language = await select(
    rl,
    "Bot language",
    languageOptions(),
    LANGUAGES.indexOf(DEFAULT_LANGUAGE) + 1,
  );

  rl.close();

  const plan = buildSetupPlan(
    { botToken, ownerId, helperIds, openRouterKey, geminiKey, groqKey, nvidiaKey, pack, language },
    () => randomBytes(32).toString("base64url"),
  );

  const step = (n: number, total: number, text: string) => `\n${paint(c.brand, `${n}/${total}`)} ${text}`;
  const total = 4;

  console.log(step(1, total, "Deploying the Worker…"));
  let deployOutput: string;
  try {
    deployOutput = await run("npx", ["wrangler", "deploy"]);
  } catch (err) {
    const hint = err instanceof CommandError ? deployFailureHint(err.output) : null;
    throw hint ? new Error(`Deploy failed.\n${hint}`) : err;
  }
  const workerUrl = findWorkersDevUrl(deployOutput);
  if (!workerUrl) throw new Error("Couldn't find the workers.dev URL in the deploy output.");

  console.log(step(2, total, "Uploading secrets…"));
  try {
    // Output is hidden on success to keep the log short. Wrangler prints key names and errors, never values.
    await run("npx", ["wrangler", "secret", "bulk"], JSON.stringify(plan.secrets), false);
  } catch (err) {
    if (err instanceof CommandError) console.error(err.output);
    throw err;
  }

  console.log(step(3, total, "Registering the Telegram webhook…"));
  const telegram = createTelegramClient(plan.secrets.TELEGRAM_BOT_TOKEN!, TELEGRAM_API);
  await telegram.setWebhook(workerUrl + plan.webhookPath, plan.secrets.TELEGRAM_WEBHOOK_SECRET!);

  console.log(step(4, total, "Sending a test message to the owner…"));
  try {
    await telegram.sendMessage(Number(plan.secrets.OWNER_TELEGRAM_ID), INSTALLED_MESSAGE);
  } catch {
    console.log(
      paint(
        c.yellow,
        "   Couldn't message the owner. Open the bot from the owner's account, press Start, then send it any message.",
      ),
    );
  }

  const helpers = plan.secrets.HELPER_TELEGRAM_IDS ? plan.secrets.HELPER_TELEGRAM_IDS.split(",").length : 0;
  console.log(`
${paint(c.green, "Done.")}
  ${paint(c.bold, "Worker:")}   ${workerUrl}
  ${paint(c.bold, "Webhook:")}  registered (secret path and header set)
  ${paint(c.bold, "Owner:")}    ${plan.secrets.OWNER_TELEGRAM_ID}
  ${paint(c.bold, "Helpers:")}  ${helpers}
Send your bot a message to try it.`);
}

main().catch((err: unknown) => {
  console.error(`\n${paint(c.red, "Setup failed:")} ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});