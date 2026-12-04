import { env } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, it, expect } from "vitest";
import type { AgentDeps } from "../src/agent/deps";
import type { CepotAgent } from "../src/agent/cepot-agent";
import { BudgetExhaustedError, countingAi, countingFetch, SubrequestBudget, SUBREQUEST_LIMIT } from "../src/runtime/budget";

describe("SubrequestBudget", () => {
  it("defaults to the platform-safe limit", () => {
    expect(SUBREQUEST_LIMIT).toBe(45);
    expect(new SubrequestBudget().remaining()).toBe(45);
  });

  it("throws once exhausted, and reset restores it", () => {
    const b = new SubrequestBudget(3);
    b.take();
    b.take();
    b.take();
    expect(() => b.take()).toThrow(BudgetExhaustedError);
    expect(b.remaining()).toBe(0);
    expect(b.canAfford(1)).toBe(false);
    expect(b.spent).toBe(3);
    b.reset();
    expect(b.remaining()).toBe(3);
    expect(b.spent).toBe(0);
  });

  it("canAfford and take(n) respect the limit", () => {
    const b = new SubrequestBudget(3);
    expect(b.canAfford(3)).toBe(true);
    expect(b.canAfford(4)).toBe(false);
    expect(() => b.take(4)).toThrow(BudgetExhaustedError);
    expect(b.spent).toBe(0);
  });
});

describe("countingFetch", () => {
  it("counts each call", async () => {
    const b = new SubrequestBudget(5);
    const inner = (async () => new Response("ok")) as typeof fetch;
    const f = countingFetch(b, inner);
    await f("http://x.invalid/a");
    await f("http://x.invalid/b");
    expect(b.spent).toBe(2);
  });

  it("does not call the inner fetch when exhausted", async () => {
    const b = new SubrequestBudget(1);
    let calls = 0;
    const inner = (async () => {
      calls++;
      return new Response("ok");
    }) as typeof fetch;
    const f = countingFetch(b, inner);
    await f("http://x.invalid/a");
    await expect(f("http://x.invalid/b")).rejects.toBeInstanceOf(BudgetExhaustedError);
    expect(calls).toBe(1);
  });
});

describe("countingAi", () => {
  it("counts run() and passes other properties through", async () => {
    const b = new SubrequestBudget(5);
    const fake = {
      run: async (model: string) => ({ response: `ran ${model}` }),
      marker: "kept",
      gateway: function (this: unknown) {
        return this === fake ? "bound-ok" : "wrong-this";
      },
    };
    const ai = countingAi(b, fake as unknown as Ai);
    expect(await ai.run("m" as never, {} as never)).toEqual({ response: "ran m" });
    expect(b.spent).toBe(1);
    expect((ai as unknown as typeof fake).marker).toBe("kept");
    expect((ai as unknown as typeof fake).gateway()).toBe("bound-ok");
    expect(b.spent).toBe(1);
  });

  it("refuses run() when exhausted", async () => {
    const b = new SubrequestBudget(0);
    let calls = 0;
    const ai = countingAi(b, { run: async () => void calls++ } as unknown as Ai);
    expect(() => ai.run("m" as never, {} as never)).toThrow(BudgetExhaustedError);
    expect(calls).toBe(0);
  });
});

describe("CepotAgent budget", () => {
  it("resets at the start of every alarm", async () => {
    const s = env.CEPOT.getByName("budget-test-0");
    await runInDurableObject(s, async (agent: CepotAgent) => {
      // onStart (which schedules the daily cleanup) has not run for a bare DO, so set an alarm ourselves.
      await agent.schedule(1, "cleanup");
      agent.deps = { now: () => 1_800_000_000_000 } as AgentDeps;
      agent.budget.take(5);
      expect(agent.budget.spent).toBe(5);
    });
    expect(await runDurableObjectAlarm(s)).toBe(true);
    await runInDurableObject(s, async (agent: CepotAgent) => {
      expect(agent.budget.spent).toBe(0);
    });
  });

  it("a second alarm starting while the first is in flight does not reset the budget", async () => {
    const s = env.CEPOT.getByName("budget-test-1");
    await runInDurableObject(s, async (agent: CepotAgent) => {
      agent.deps = { now: () => 1_800_000_000_000 } as AgentDeps;
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      let entered = 0;
      // The host alarm hook runs inside every alarm: hold the first one open there.
      (agent as unknown as { onAlarm: () => Promise<void> }).onAlarm = async () => {
        if (entered++ === 0) await gate;
      };
      const first = agent.alarm();
      await new Promise((r) => setTimeout(r, 20));
      agent.budget.take(7); // spent by the first invocation's work
      await agent.alarm(); // overlapping alarm, nothing due
      expect(agent.budget.spent).toBe(7);
      release();
      await first;
      await agent.alarm(); // none in flight now: resets
      expect(agent.budget.spent).toBe(0);
    });
  });
});
