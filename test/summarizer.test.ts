import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, it, expect, vi } from "vitest";
import type { CepotAgent } from "../src/agent/cepot-agent";
import { DEFER_SECONDS } from "../src/agent/cepot-agent";
import { buildContext } from "../src/agent/context";
import { cleanSummary, summarizeChat, SUMMARY_KEEP, SUMMARY_MAX_CHARS, SUMMARY_TRIGGER, TRANSCRIPT_END, TRANSCRIPT_START } from "../src/agent/summarizer";
import { BrandStore } from "../src/brand/store";
import { HistoryStore } from "../src/history/store";
import { MemoryStore } from "../src/memory/store";
import { loadPack } from "../src/packs/registry";
import { BudgetExhaustedError } from "../src/runtime/budget";
import { count, NOW, useFakes } from "./helpers/agent";
import { scriptedModel } from "./helpers/fake-model";

let n = 0;
const stub = () => env.CEPOT.getByName(`summarizer-test-${n++}`);
const CHAT = 5;

/** Stores `total` alternating user/assistant messages ("pesan 1", ...) and returns their ids in order. */
function seed(state: DurableObjectState, total: number, from = 1): number[] {
  const ids: number[] = [];
  for (let i = from; i < from + total; i++) {
    state.storage.sql.exec(
      "INSERT INTO messages (chat_id, role, text, html, update_id, created_at) VALUES (?, ?, ?, NULL, ?, ?)",
      CHAT, i % 2 === 1 ? "user" : "assistant", `pesan ${i}`, 1000 + i, NOW,
    );
    ids.push(Number(state.storage.sql.exec<{ id: number }>("SELECT last_insert_rowid() AS id").one().id));
  }
  return ids;
}

const promptText = (model: ReturnType<typeof scriptedModel>, call: number) =>
  JSON.stringify(model.doGenerateCalls[call]!.prompt);

describe("summarizeChat", () => {
  it("folds all but the last 10 of 35 messages and the context shows the summary plus those 10", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
      const { model } = useFakes(agent, state, { model: [{ text: "Ringkasan: Bu Ani tanya paket." }] });
      const ids = seed(state, 35);
      const history = new HistoryStore(state.storage.sql);

      const out = await summarizeChat(CHAT, { history, router: agent.deps!.router, now: () => NOW });

      expect(out).toBe("done");
      expect(history.summary(CHAT)).toEqual({ text: "Ringkasan: Bu Ani tanya paket.", throughId: ids[24] });
      expect(history.unsummarizedCount(CHAT)).toBe(SUMMARY_KEEP);
      const prompt = promptText(model, 0);
      expect(prompt).toContain("pesan 25");
      expect(prompt).not.toContain("pesan 26");
      expect(prompt.indexOf(TRANSCRIPT_START)).toBeLessThan(prompt.indexOf("pesan 1"));
      expect(prompt.indexOf("pesan 25")).toBeLessThan(prompt.indexOf(TRANSCRIPT_END));
      expect(prompt).toContain("Ringkas dalam bahasa Indonesia, maksimal 150 kata, simpan fakta penting");

      const ctx = buildContext(
        { chatId: CHAT, fromId: 1, userText: "baru", today: "2026-12-03", language: "id" },
        {
          memory: new MemoryStore(state.storage.sql, () => NOW),
          history,
          brand: new BrandStore(state.storage.sql, () => NOW),
          pack: loadPack("general"),
          language: "id",
        },
      );
      expect(ctx.system).toContain("Ringkasan: Bu Ani tanya paket.");
      const body = ctx.messages.map((m) => String(m.content)).join("\n");
      expect(body).toContain("pesan 35");
      expect(body).not.toContain("pesan 25");
    });
  });

  it("skips below the trigger without calling the model", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
      const { calls } = useFakes(agent, state);
      seed(state, SUMMARY_TRIGGER);
      const history = new HistoryStore(state.storage.sql);
      expect(await summarizeChat(CHAT, { history, router: agent.deps!.router, now: () => NOW })).toBe("skipped");
      expect(calls()).toBe(0);
      expect(history.summary(CHAT)).toBeNull();
    });
  });

  it("a second run folds only the new messages and sends the old summary", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
      const { model } = useFakes(agent, state, { model: [{ text: "Ringkasan satu" }, { text: "Ringkasan dua" }] });
      const history = new HistoryStore(state.storage.sql);
      const deps = { history, router: agent.deps!.router, now: () => NOW };
      seed(state, 35);
      await summarizeChat(CHAT, deps);
      const ids = seed(state, 25, 36); // 35 unsummarized again
      expect(await summarizeChat(CHAT, deps)).toBe("done");

      const prompt = promptText(model, 1);
      expect(prompt).toContain("Ringkasan satu");
      expect(prompt).toContain("pesan 26");
      expect(prompt).toContain("pesan 50");
      expect(prompt).not.toContain("pesan 25\\n");
      expect(prompt).not.toContain("pesan 51");
      expect(history.summary(CHAT)).toEqual({ text: "Ringkasan dua", throughId: ids[14] });
    });
  });

  it("folds a long backlog oldest first, 100 at a time, losing and repeating nothing", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
      const { model } = useFakes(agent, state, { model: [{ text: "satu" }, { text: "dua" }] });
      const history = new HistoryStore(state.storage.sql);
      const deps = { history, router: agent.deps!.router, now: () => NOW };
      const ids = seed(state, 140);

      expect(await summarizeChat(CHAT, deps)).toBe("done");
      expect(history.summary(CHAT)!.throughId).toBe(ids[99]);
      expect(await summarizeChat(CHAT, deps)).toBe("done");
      expect(history.summary(CHAT)!.throughId).toBe(ids[129]);
      expect(history.unsummarizedCount(CHAT)).toBe(SUMMARY_KEEP);

      const folded = (call: number) => [...promptText(model, call).matchAll(/pesan (\d+)/g)].map((m) => Number(m[1]));
      expect(folded(0)).toEqual(Array.from({ length: 100 }, (_, i) => i + 1));
      expect(folded(1)).toEqual(Array.from({ length: 30 }, (_, i) => i + 101));
    });
  });

  it("caps and cleans the summary, and saves nothing for an empty answer", async () => {
    expect(cleanSummary("  a\u0000b\u001b[31m\nc\u0007  ")).toBe("ab[31m\nc");
    expect(cleanSummary("x".repeat(5000)).length).toBe(SUMMARY_MAX_CHARS);

    await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
      useFakes(agent, state, { model: [{ text: "y".repeat(5000) }, { text: " \u0000 " }] });
      const history = new HistoryStore(state.storage.sql);
      const deps = { history, router: agent.deps!.router, now: () => NOW };
      seed(state, 35);
      expect(await summarizeChat(CHAT, deps)).toBe("done");
      expect(history.summary(CHAT)!.text.length).toBe(SUMMARY_MAX_CHARS);

      const before = history.summary(CHAT);
      seed(state, 25, 36);
      expect(await summarizeChat(CHAT, deps)).toBe("skipped");
      expect(history.summary(CHAT)).toEqual(before);
    });
  });
});

describe("CepotAgent.summarize", () => {
  it("swallows AllModelsFailedError: nothing saved, nothing thrown, no secrets logged", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
      useFakes(agent, state, { model: [new Error("boom sk-secret"), new Error("boom")] });
      seed(state, 35);
      const err = vi.spyOn(console, "error").mockImplementation(() => {});
      await expect(agent.summarize({ chatId: CHAT })).resolves.toBeUndefined();
      expect(count(state, "SELECT COUNT(*) AS n FROM summaries")).toBe(0);
      expect(err).toHaveBeenCalled();
      expect(JSON.stringify(err.mock.calls)).not.toMatch(/sk-secret|pesan/);
      err.mockRestore();
    });
  });

  it("reschedules without a model call when the budget is too low", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
      const { calls } = useFakes(agent, state);
      seed(state, 35);
      vi.spyOn(agent.budget, "canAfford").mockReturnValue(false);
      await agent.summarize({ chatId: CHAT });
      expect(calls()).toBe(0);
      const job = agent.getSchedules().find((s) => s.callback === "summarize");
      expect(job?.payload).toEqual({ chatId: CHAT });
      expect(DEFER_SECONDS).toBeGreaterThan(0);
      expect(count(state, "SELECT COUNT(*) AS n FROM summaries")).toBe(0);
    });
  });

  it("reschedules (never throws) when the router throws BudgetExhaustedError, bare or wrapped", async () => {
    for (const make of [() => new BudgetExhaustedError(), () => new Error("wrapped", { cause: new BudgetExhaustedError() })]) {
      await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
        const { calls } = useFakes(agent, state);
        seed(state, 35);
        const router = agent.deps!.router;
        vi.spyOn(router, "generate").mockRejectedValue(make());
        await expect(agent.summarize({ chatId: CHAT })).resolves.toBeUndefined();
        expect(calls()).toBe(0);
        expect(agent.getSchedules().filter((s) => s.callback === "summarize")).toHaveLength(1);
        expect(count(state, "SELECT COUNT(*) AS n FROM summaries")).toBe(0);
      });
    }
  });

  it("summarizes on success", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
      useFakes(agent, state, { model: [{ text: "Ringkas." }] });
      seed(state, 35);
      await agent.summarize({ chatId: CHAT });
      expect(count(state, "SELECT COUNT(*) AS n FROM summaries WHERE chat_id = ?", CHAT)).toBe(1);
    });
  });
});
