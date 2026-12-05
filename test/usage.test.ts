import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, it, expect } from "vitest";
import type { CepotAgent } from "../src/agent/cepot-agent";
import type { ProviderId } from "../src/models/specs";
import { UsageStore } from "../src/models/usage";

let n = 0;
const stub = () => env.CEPOT.getByName(`usage-test-${n++}`);

const DEC_3_LATE = Date.UTC(2026, 11, 3, 23, 59, 59);
const DEC_4_START = Date.UTC(2026, 11, 4, 0, 0, 0);

function recordMany(usage: UsageStore, provider: ProviderId, count: number, ok = true) {
  for (let i = 0; i < count; i++) usage.record(provider, ok);
}

describe("UsageStore", () => {
  it("counts calls and failures per provider for today", async () => {
    await runInDurableObject(stub(), async (_agent: CepotAgent, state) => {
      const usage = new UsageStore(state.storage.sql, () => DEC_3_LATE);
      expect(usage.today()).toEqual([]);
      usage.record("openrouter", true);
      usage.record("openrouter", false);
      usage.record("workers-ai", true);
      expect(usage.today()).toEqual([
        { provider: "openrouter", calls: 2, failures: 1 },
        { provider: "workers-ai", calls: 1, failures: 0 },
      ]);
    });
  });

  it("records tokens per provider+model and still counts calls without tokens", async () => {
    await runInDurableObject(stub(), async (_agent: CepotAgent, state) => {
      const usage = new UsageStore(state.storage.sql, () => DEC_3_LATE);
      usage.record("groq", true, { input: 100, output: 50 }, "openai/gpt-oss-120b");
      expect(usage.todayModels()[0]).toMatchObject({
        provider: "groq",
        model: "openai/gpt-oss-120b",
        tokens: 150,
      });
      // A call without tokens still increments the provider's call count, but not a model row.
      usage.record("groq", true);
      expect(usage.today()).toContainEqual({ provider: "groq", calls: 2, failures: 0 });
      expect(usage.todayModels()[0]).toMatchObject({ calls: 1, tokens: 150 });
    });
  });

  it("keys each row by the UTC date", async () => {
    await runInDurableObject(stub(), async (_agent: CepotAgent, state) => {
      let now = DEC_3_LATE;
      const usage = new UsageStore(state.storage.sql, () => now);
      usage.record("openrouter", true);
      now = DEC_4_START;
      expect(usage.today()).toEqual([]);
      usage.record("openrouter", true);
      const days = state.storage.sql
        .exec<{ day: string; calls: number }>("SELECT day, calls FROM usage_daily ORDER BY day")
        .toArray()
        .map((r) => [r.day, Number(r.calls)]);
      expect(days).toEqual([
        ["2026-12-03", 1],
        ["2026-12-04", 1],
      ]);
    });
  });

  it("warns once a day when OpenRouter calls reach 80% of the cap", async () => {
    await runInDurableObject(stub(), async (_agent: CepotAgent, state) => {
      let now = DEC_3_LATE;
      const usage = new UsageStore(state.storage.sql, () => now);
      expect(usage.shouldWarnOpenRouter(50)).toBe(false);
      recordMany(usage, "openrouter", 39);
      expect(usage.shouldWarnOpenRouter(50)).toBe(false);
      usage.record("openrouter", false);
      expect(usage.shouldWarnOpenRouter(50)).toBe(true);
      expect(usage.shouldWarnOpenRouter(50)).toBe(false);
      usage.record("openrouter", true);
      expect(usage.shouldWarnOpenRouter(50)).toBe(false);

      // A new UTC day starts from zero and can warn again.
      now = DEC_4_START;
      expect(usage.shouldWarnOpenRouter(50)).toBe(false);
      recordMany(usage, "openrouter", 40);
      expect(usage.shouldWarnOpenRouter(50)).toBe(true);
    });
  });

  it("ignores other providers' calls", async () => {
    await runInDurableObject(stub(), async (_agent: CepotAgent, state) => {
      const usage = new UsageStore(state.storage.sql, () => DEC_3_LATE);
      recordMany(usage, "workers-ai", 45);
      expect(usage.shouldWarnOpenRouter(50)).toBe(false);
    });
  });

  it("never warns without a positive cap", async () => {
    await runInDurableObject(stub(), async (_agent: CepotAgent, state) => {
      const usage = new UsageStore(state.storage.sql, () => DEC_3_LATE);
      recordMany(usage, "openrouter", 3);
      expect(usage.shouldWarnOpenRouter(0)).toBe(false);
    });
  });
});
