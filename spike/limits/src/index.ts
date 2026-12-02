// M0 throwaway spike: measures CPU, wall time and subrequest limits on the Workers Free plan.
// GET /probe/<loop|context|subrequests>?provider=openrouter|workers-ai&model=<id>&run=<label>&key=<PROBE_KEY>
// GET /results?key=<PROBE_KEY>
import { Agent, getAgentByName } from "agents";
import { generateText, isStepCount, tool } from "ai";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { createWorkersAI } from "workers-ai-provider";
import { z } from "zod";

interface Env {
  SPIKE: DurableObjectNamespace<SpikeAgent>;
  AI: Ai;
  OPENROUTER_API_KEY: string;
  PROBE_KEY: string;
}

type ProbeName = "loop" | "context" | "subrequests";
interface Probe {
  name: ProbeName;
  provider: "openrouter" | "workers-ai";
  model: string;
  run: string;
}

const DEFAULT_MODEL = {
  openrouter: "google/gemma-4-31b-it:free",
  "workers-ai": "@cf/zai-org/glm-4.7-flash",
} as const;

const PARAGRAPH =
  "Umroh adalah ibadah yang dirindukan banyak keluarga Indonesia. Persiapan dokumen seperti paspor, " +
  "vaksin meningitis, dan pas foto perlu dilakukan jauh hari agar keberangkatan berjalan lancar. ";

export class SpikeAgent extends Agent<Env> {
  async onStart(): Promise<void> {
    this.sql`CREATE TABLE IF NOT EXISTS results (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT, json TEXT)`;
  }

  async start(probe: Probe): Promise<string> {
    return this.queue("runProbe", probe);
  }

  async runProbe(probe: Probe): Promise<void> {
    const started = Date.now();
    let record: Record<string, unknown>;
    try {
      const detail =
        probe.name === "loop" ? await this.loop(probe) : probe.name === "context" ? await this.context(probe) : await this.subrequests();
      record = { ...probe, ok: true, wallMs: Date.now() - started, ...detail };
    } catch (err) {
      record = { ...probe, ok: false, wallMs: Date.now() - started, error: String(err).slice(0, 400) };
    }
    const json = JSON.stringify(record);
    console.log(json);
    this.sql`INSERT INTO results (at, json) VALUES (${new Date().toISOString()}, ${json})`;
  }

  results(): unknown[] {
    return this.sql<{ at: string; json: string }>`SELECT at, json FROM results ORDER BY id`.map((r) => ({
      at: r.at,
      ...JSON.parse(r.json),
    }));
  }

  private model(probe: Probe) {
    return probe.provider === "openrouter"
      ? createOpenRouter({ apiKey: this.env.OPENROUTER_API_KEY })(probe.model)
      : createWorkersAI({ binding: this.env.AI })(probe.model as Parameters<ReturnType<typeof createWorkersAI>>[0]);
  }

  /** A 6-step tool loop, like a real agent turn. */
  private async loop(probe: Probe) {
    let toolCalls = 0;
    const result = await generateText({
      model: this.model(probe),
      tools: {
        get_time: tool({
          description: "Returns the current time as an ISO string.",
          inputSchema: z.object({}),
          execute: async () => {
            toolCalls++;
            return new Date().toISOString();
          },
        }),
      },
      stopWhen: isStepCount(6),
      prompt: "Panggil tool get_time tiga kali, satu panggilan per langkah, lalu sebutkan ketiga waktunya.",
    });
    return { steps: result.steps.length, toolCalls, textChars: result.text.length };
  }

  /** ~30k-token prompt plus 200 SQLite rows written and read back, then one model call. */
  private async context(probe: Probe) {
    this.sql`CREATE TABLE IF NOT EXISTS fake_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT)`;
    for (let i = 0; i < 200; i++) this.sql`INSERT INTO fake_messages (text) VALUES (${PARAGRAPH})`;
    const rows = this.sql<{ text: string }>`SELECT text FROM fake_messages ORDER BY id DESC LIMIT 200`;
    const history = rows.map((r) => r.text).join("\n");
    const prompt = PARAGRAPH.repeat(600) + "\n\n" + history + "\n\nRingkas teks di atas dalam satu kalimat.";
    const parsed = JSON.parse(JSON.stringify({ prompt })) as { prompt: string };
    const result = await generateText({ model: this.model(probe), prompt: parsed.prompt });
    return { rows: rows.length, promptChars: parsed.prompt.length, textChars: result.text.length };
  }

  /** Sequential fetches until one fails; reports the first failing index. */
  private async subrequests() {
    for (let i = 1; i <= 60; i++) {
      try {
        const res = await fetch(`https://example.com/?i=${i}`);
        await res.arrayBuffer();
      } catch (err) {
        return { failedAt: i, error: String(err).slice(0, 300) };
      }
    }
    return { failedAt: null };
  }
}

const PROBES: ProbeName[] = ["loop", "context", "subrequests"];

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    if (!env.PROBE_KEY || url.searchParams.get("key") !== env.PROBE_KEY) return new Response("Not found", { status: 404 });
    const agent = await getAgentByName(env.SPIKE, "main");

    if (url.pathname === "/results") return Response.json(await agent.results());

    const name = url.pathname.replace("/probe/", "") as ProbeName;
    if (!PROBES.includes(name)) return new Response("Not found", { status: 404 });
    const provider = url.searchParams.get("provider") === "workers-ai" ? "workers-ai" : "openrouter";
    const probe: Probe = {
      name,
      provider,
      model: url.searchParams.get("model") ?? DEFAULT_MODEL[provider],
      run: url.searchParams.get("run") ?? new Date().toISOString(),
    };
    await agent.start(probe);
    return new Response(`queued ${name} (${provider}: ${probe.model})\n`);
  },
} satisfies ExportedHandler<Env>;
