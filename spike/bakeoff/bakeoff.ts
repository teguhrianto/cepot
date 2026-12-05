// M0 model bake-off: 3 Indonesian writing tasks + 20 scripted tool turns per candidate model.
// Usage: npm run bakeoff [-- --models id1,id2]
// Resumable: finished outputs in bakeoff/out/ are skipped. OpenRouter calls are paced to 20/min and
// capped at 45 per UTC day (free tier: 50/day), so a full run takes 2–3 days.
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { generateText, type LanguageModel } from "ai";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { SCHEMAS, TOOL_SYSTEM, TOOL_TURNS, TOOLS, WRITING_PROMPTS, WRITING_SYSTEM, type ToolName } from "./fixtures";

interface Candidate {
  provider: "openrouter" | "workers-ai" | "gemini" | "groq";
  id: string;
}

const CANDIDATES: Candidate[] = [
  { provider: "openrouter", id: "google/gemma-4-31b-it:free" },
  { provider: "openrouter", id: "nvidia/nemotron-3-ultra-550b-a55b:free" },
  { provider: "openrouter", id: "baidu/ernie-5.5-flash-preview:free" },
  { provider: "openrouter", id: "nvidia/nemotron-3.5-super-vl:free" },
  { provider: "workers-ai", id: "@cf/zai-org/glm-4.7-flash" },
  { provider: "workers-ai", id: "@cf/aisingapore/gemma-sea-lion-v4-27b-it" },
  { provider: "workers-ai", id: "@cf/meta/llama-3.3-70b-instruct-fp8-fast" },
  { provider: "workers-ai", id: "@cf/openai/gpt-oss-120b" },
  // M2.5 research: free-tier providers via their OpenAI-compatible endpoints.
  { provider: "gemini", id: "gemini-3.8-flash" },
  { provider: "groq", id: "openai/gpt-oss-120b" },
];

const OUT = join(import.meta.dirname, "out");
const OPENROUTER_DAILY_CAP = 45;
const OPENROUTER_GAP_MS = 3_500;

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name} in bakeoff/.env (see .env.example)`);
  return value;
}

const slug = (id: string) => id.replace(/[^a-z0-9.-]+/gi, "_");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class BudgetExhausted extends Error {}

/** Persists today's OpenRouter call count so the cap holds across runs. */
async function openRouterBudget() {
  const file = join(OUT, "usage.json");
  const today = new Date().toISOString().slice(0, 10);
  const saved = existsSync(file) ? (JSON.parse(await readFile(file, "utf8")) as { date: string; calls: number }) : null;
  let calls = saved?.date === today ? saved.calls : 0;
  let last = 0;
  return async function spend(): Promise<void> {
    if (calls >= OPENROUTER_DAILY_CAP) throw new BudgetExhausted(`OpenRouter daily cap (${OPENROUTER_DAILY_CAP}) reached`);
    const wait = last + OPENROUTER_GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    last = Date.now();
    calls++;
    await writeFile(file, JSON.stringify({ date: today, calls }));
  };
}

function modelFor(candidate: Candidate): LanguageModel {
  if (candidate.provider === "openrouter") return createOpenRouter({ apiKey: env("OPENROUTER_API_KEY") })(candidate.id);
  if (candidate.provider === "gemini")
    return createOpenAICompatible({
      name: "gemini",
      baseURL: "https://generativelanguage.googleapis.com/v1beta/openai/",
      apiKey: env("GEMINI_API_KEY"),
    })(candidate.id);
  if (candidate.provider === "groq")
    return createOpenAICompatible({
      name: "groq",
      baseURL: "https://api.groq.com/openai/v1",
      apiKey: env("GROQ_API_KEY"),
    })(candidate.id);
  return createOpenAICompatible({
    name: "workers-ai",
    baseURL: `https://api.cloudflare.com/client/v4/accounts/${env("CLOUDFLARE_ACCOUNT_ID")}/ai/v1`,
    apiKey: env("CLOUDFLARE_API_TOKEN"),
  })(candidate.id);
}

/** A simple per-call gap so a provider's per-minute limit is not tripped. */
function pacer(gapMs: number): () => Promise<void> {
  let last = 0;
  return async () => {
    const wait = last + gapMs - Date.now();
    if (wait > 0) await sleep(wait);
    last = Date.now();
  };
}

/** The right spend/pacing function for a candidate: OpenRouter's daily budget, a per-minute gap, or nothing. */
function spendFor(candidate: Candidate, openRouterSpend: () => Promise<void>): () => Promise<void> {
  if (candidate.provider === "openrouter") return openRouterSpend;
  if (candidate.provider === "gemini") return pacer(12_000); // free tier ~5 RPM
  if (candidate.provider === "groq") return pacer(6_000); // free tier ~10 RPM
  return async () => {};
}

async function runWriting(candidate: Candidate, model: LanguageModel, dir: string, spend: () => Promise<void>) {
  for (const task of WRITING_PROMPTS) {
    const file = join(dir, `writing-${task.id}.md`);
    if (existsSync(file)) continue;
    await spend();
    const started = Date.now();
    try {
      // Explicit cap: some endpoints default to 256 output tokens, which truncates the samples.
      const result = await generateText({ model, system: WRITING_SYSTEM, prompt: task.prompt, maxRetries: 0, maxOutputTokens: 4096 });
      const header = `# ${candidate.id} · ${task.id}\n\n_${Date.now() - started} ms · ${result.usage.outputTokens ?? "?"} output tokens_\n\n> ${task.prompt}\n\n---\n\n`;
      await writeFile(file, header + result.text + "\n\n---\n**Rating (1–5)** natural Indonesian: __ · would post it: __\n");
      console.log(`  ✓ writing ${task.id}`);
    } catch (err) {
      rethrowLimits(err, candidate);
      await writeFile(file, `# ${candidate.id} · ${task.id}\n\nERROR: ${String(err).slice(0, 500)}\n`);
      console.log(`  ✗ writing ${task.id}: ${String(err).slice(0, 120)}`);
    }
  }
}

async function runTools(candidate: Candidate, model: LanguageModel, dir: string, spend: () => Promise<void>) {
  const toolsDir = join(dir, "tools");
  await mkdir(toolsDir, { recursive: true });
  for (const [n, turn] of TOOL_TURNS.entries()) {
    const file = join(toolsDir, `${String(n + 1).padStart(2, "0")}.json`);
    if (existsSync(file)) continue;
    await spend();
    const started = Date.now();
    let record: Record<string, unknown>;
    try {
      const result = await generateText({ model, system: TOOL_SYSTEM, prompt: turn.message, tools: TOOLS, maxRetries: 0 });
      const call = result.toolCalls[0];
      const input = (call?.input ?? {}) as Record<string, unknown>;
      const schemaOk = call ? SCHEMAS[call.toolName as ToolName]?.safeParse(input).success === true : false;
      const pass = call?.toolName === turn.tool && schemaOk && turn.check(input);
      record = { message: turn.message, expected: turn.tool, got: call?.toolName ?? null, input, schemaOk, pass, ms: Date.now() - started, text: result.text.slice(0, 200) };
    } catch (err) {
      rethrowLimits(err, candidate);
      record = { message: turn.message, expected: turn.tool, pass: false, error: String(err).slice(0, 300), ms: Date.now() - started };
    }
    await writeFile(file, JSON.stringify(record, null, 2));
    console.log(`  ${record.pass ? "✓" : "✗"} tool ${n + 1}: ${turn.message.slice(0, 50)}`);
  }
}

/** A model that is temporarily unavailable: skip it for this run, leaving its outputs unwritten so a later run retries. */
class ModelBusy extends Error {}

/**
 * OpenRouter's own daily free-model cap stops the whole run. An upstream provider rate-limiting one
 * model only skips that model. Any other error is recorded as that test's result.
 */
function rethrowLimits(err: unknown, candidate: Candidate): void {
  const text = String((err as { responseBody?: string })?.responseBody ?? "") + String(err);
  const e = err as { statusCode?: number };
  if (/free-models-per-day|daily.*limit/i.test(text)) throw new BudgetExhausted("OpenRouter daily free-model limit reached");
  if (/\b4006\b|neurons|daily free allocation/i.test(text)) throw new ModelBusy(`Workers AI daily allocation used up (${candidate.id})`);
  if (e?.statusCode === 429 || /\b429\b|rate[- ]limit/i.test(text)) throw new ModelBusy(`${candidate.id} is rate-limited upstream`);
}

/** Numbers sent as numeric strings ("3", "15000000") become numbers, as Cepot's tool schemas will accept. */
function coerceNumbers(input: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(input).map(([k, v]) => [k, typeof v === "string" && /^\d+(\.\d+)?$/.test(v) ? Number(v) : v]),
  );
}

const WRITE_TOOLS = new Set<ToolName>(["add_booking", "set_checklist_item", "record_payment", "schedule_content", "remember"]);

interface ToolRecord {
  pass: boolean;
  ms: number;
  expected: ToolName;
  got?: ToolName | null;
  input?: Record<string, unknown>;
}

async function summarize() {
  const rows = [
    "| Model | Writing done | Tools: strict | Tools: lenient¹ | Looked up first² | Avg tool latency |",
    "|---|---|---|---|---|---|",
  ];
  for (const c of CANDIDATES) {
    const dir = join(OUT, slug(c.id));
    if (!existsSync(dir)) continue;
    const writing = (await readdir(dir)).filter((f) => f.startsWith("writing-")).length;
    const toolFiles = existsSync(join(dir, "tools")) ? (await readdir(join(dir, "tools"))).sort() : [];
    const results = await Promise.all(
      toolFiles.map(async (f) => ({ n: Number(f.slice(0, 2)) - 1, r: JSON.parse(await readFile(join(dir, "tools", f), "utf8")) as ToolRecord })),
    );
    const strict = results.filter(({ r }) => r.pass).length;
    const lenient = results.filter(({ n, r }) => {
      if (r.pass) return true;
      if (r.got !== r.expected || !r.input) return false;
      const input = coerceNumbers(r.input);
      return SCHEMAS[r.expected].safeParse(input).success && TOOL_TURNS[n]!.check(input);
    }).length;
    const lookedUp = results.filter(({ r }) => !r.pass && r.got === "list_bookings" && WRITE_TOOLS.has(r.expected)).length;
    const avg = results.length ? Math.round(results.reduce((s, { r }) => s + r.ms, 0) / results.length) : 0;
    rows.push(`| ${c.id} | ${writing}/${WRITING_PROMPTS.length} | ${strict}/${results.length} | ${lenient}/${results.length} | ${lookedUp} | ${avg} ms |`);
  }
  rows.push(
    "",
    "¹ Strict, plus numbers sent as numeric strings accepted (Cepot's schemas will coerce them).",
    "² Failed turns where the model called `list_bookings` before a write. In a multi-step agent loop this is often the right first step.",
  );
  await writeFile(join(OUT, "summary.md"), rows.join("\n") + "\n");
  console.log("\n" + rows.join("\n"));
}

async function main() {
  const only = process.argv.includes("--models") ? process.argv[process.argv.indexOf("--models") + 1]?.split(",") : undefined;
  await mkdir(OUT, { recursive: true });
  const openRouterSpend = await openRouterBudget();
  try {
    for (const candidate of CANDIDATES.filter((c) => !only || only.includes(c.id))) {
      console.log(`\n${candidate.provider} · ${candidate.id}`);
      const dir = join(OUT, slug(candidate.id));
      await mkdir(dir, { recursive: true });
      const model = modelFor(candidate);
      const spend = spendFor(candidate, openRouterSpend);
      try {
        await runWriting(candidate, model, dir, spend);
        await runTools(candidate, model, dir, spend);
      } catch (err) {
        if (!(err instanceof ModelBusy)) throw err;
        console.log(`  ⏭  ${err.message}; skipping it this run (unfinished outputs will be retried next run)`);
      }
    }
  } catch (err) {
    if (!(err instanceof BudgetExhausted)) throw err;
    console.log(`\n⏸  ${err.message}. Progress saved; run \`npm run bakeoff\` again after 07:00 WIB.`);
  }
  await summarize();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
