import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { APICallError, tool, type ModelMessage } from "ai";
import type { MockLanguageModelV4 } from "ai/test";
import { describe, it, expect, vi } from "vitest";
import { z } from "zod";
import type { CepotAgent } from "../src/agent/cepot-agent";
import { createDeps } from "../src/agent/deps";
import type { CepotConfig } from "../src/config";
import { AllModelsFailedError, classifyModelError, type FailureKind } from "../src/models/errors";
import { createModelFactory, MissingProviderKeyError } from "../src/models/providers";
import { ModelRouter, ROLE_MAX_TOKENS } from "../src/models/router";
import { ProviderPacer, type Pacer } from "../src/models/pacing";
import { formatModelSpec, parseModelSpec, type ModelSpec, type ProviderId, type Role } from "../src/models/specs";
import { UsageStore } from "../src/models/usage";
import { BudgetExhaustedError, countingFetch, SubrequestBudget } from "../src/runtime/budget";
import { scriptedModel, type ScriptedStep } from "./helpers/fake-model";

let n = 0;
const stub = () => env.CEPOT.getByName(`router-test-${n++}`);

const NOW = Date.UTC(2026, 11, 3, 10, 0, 0);
const MESSAGES: ModelMessage[] = [{ role: "user", content: "halo" }];
const PARAMS = { system: "Kamu Cepot.", messages: MESSAGES };

const A = "openrouter/a:free";
const B = "workers-ai/@cf/b";

function apiError(statusCode: number | undefined, responseBody = "", opts: { message?: string; cause?: unknown } = {}) {
  return new APICallError({
    message: opts.message ?? `HTTP ${statusCode ?? "?"}`,
    url: "https://provider.invalid/v1/chat/completions",
    requestBodyValues: {},
    statusCode,
    responseBody,
    cause: opts.cause,
  });
}

/** Like the counting fetch the real factory wires in: every model call spends one subrequest first. */
function spending(budget: SubrequestBudget, model: MockLanguageModelV4): MockLanguageModelV4 {
  const inner = model.doGenerate;
  model.doGenerate = async (options) => {
    budget.take(1);
    return inner(options);
  };
  return model;
}

/** Specs in insertion order; "missing" makes the factory throw MissingProviderKeyError for that spec. */
function harness(state: DurableObjectState, chat: Record<string, ScriptedStep[] | "missing">, budget = new SubrequestBudget()) {
  const usage = new UsageStore(state.storage.sql, () => NOW);
  const specs = Object.keys(chat).map(parseModelSpec);
  const models = new Map<string, MockLanguageModelV4>();
  for (const [key, script] of Object.entries(chat)) {
    if (script !== "missing") models.set(key, spending(budget, scriptedModel(script, key)));
  }
  const factory = vi.fn((spec: ModelSpec) => {
    const model = models.get(formatModelSpec(spec));
    if (!model) throw new MissingProviderKeyError(spec.provider);
    return model;
  });
  const router = new ModelRouter({ factory, roles: { chat: specs, writing: specs, background: specs }, budget, usage });
  const calls = (key: string) => models.get(key)?.doGenerateCalls.length ?? 0;
  return { router, factory, usage, budget, calls, models };
}

async function failure(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (err) {
    return err;
  }
  throw new Error("expected the promise to reject");
}

describe("ModelRouter.generate", () => {
  it("uses the first model when it answers, counting one call and spending one subrequest", async () => {
    await runInDurableObject(stub(), async (_agent: CepotAgent, state) => {
      const h = harness(state, { [A]: [{ text: "halo juga" }], [B]: [{ text: "unused" }] });
      const { result, spec } = await h.router.generate("chat", PARAMS);
      expect(result.text).toBe("halo juga");
      expect(spec).toEqual(parseModelSpec(A));
      expect(h.calls(B)).toBe(0);
      expect(h.usage.today()).toEqual([{ provider: "openrouter", calls: 1, failures: 0 }]);
      // The router only checks the budget; the counting fetch is the one place that spends it.
      expect(h.budget.spent).toBe(1);
    });
  });

  it("falls back to the next model on a 429 and records the failure", async () => {
    await runInDurableObject(stub(), async (_agent: CepotAgent, state) => {
      const h = harness(state, {
        [A]: [apiError(429, '{"error":{"message":"a:free is temporarily rate-limited upstream"}}')],
        [B]: [{ text: "dari B" }],
      });
      const { result, spec } = await h.router.generate("chat", PARAMS);
      expect(spec).toEqual(parseModelSpec(B));
      expect(result.text).toBe("dari B");
      expect(h.usage.today()).toEqual([
        { provider: "openrouter", calls: 1, failures: 1 },
        { provider: "workers-ai", calls: 1, failures: 0 },
      ]);
    });
  });

  it("auto-failover: a gemini 429 falls through to groq and records gemini's failure", async () => {
    await runInDurableObject(stub(), async (_agent: CepotAgent, state) => {
      const h = harness(state, {
        "google/gemini-3.8-flash": [apiError(429, "rate limited")],
        "groq/openai/gpt-oss-120b": [{ text: "dari groq" }],
      });
      const { result, spec } = await h.router.generate("chat", PARAMS);
      expect(spec).toEqual(parseModelSpec("groq/openai/gpt-oss-120b"));
      expect(result.text).toBe("dari groq");
      expect(h.usage.today()).toEqual([
        { provider: "google", calls: 1, failures: 1 },
        { provider: "groq", calls: 1, failures: 0 },
      ]);
    });
  });

  it("throws AllModelsFailedError with allQuota when every model is out of its daily quota", async () => {
    await runInDurableObject(stub(), async (_agent: CepotAgent, state) => {
      const neurons = "4006: you have used up your daily free allocation of 10,000 neurons, please upgrade";
      const h = harness(state, { [A]: [apiError(undefined, neurons, { message: neurons })], [B]: [new Error(neurons)] });
      const err = await failure(h.router.generate("chat", PARAMS));
      expect(err).toBeInstanceOf(AllModelsFailedError);
      const all = err as AllModelsFailedError;
      expect(all.allQuota).toBe(true);
      expect(all.failures).toEqual([
        { spec: parseModelSpec(A), kind: "quota_exhausted" },
        { spec: parseModelSpec(B), kind: "quota_exhausted" },
      ]);
      expect(h.usage.today()).toEqual([
        { provider: "openrouter", calls: 1, failures: 1 },
        { provider: "workers-ai", calls: 1, failures: 1 },
      ]);
    });
  });

  it("reports allQuota false for a mix of rate limits and outages", async () => {
    await runInDurableObject(stub(), async (_agent: CepotAgent, state) => {
      const h = harness(state, { [A]: [apiError(429, "slow down")], [B]: [apiError(500, "internal error")] });
      const err = (await failure(h.router.generate("chat", PARAMS))) as AllModelsFailedError;
      expect(err).toBeInstanceOf(AllModelsFailedError);
      expect(err.allQuota).toBe(false);
      expect(err.failures.map((f) => f.kind)).toEqual(["rate_limited", "unavailable"]);
    });
  });

  it("keeps upstream bodies (which may echo keys) out of the error message", async () => {
    await runInDurableObject(stub(), async (_agent: CepotAgent, state) => {
      const h = harness(state, { [A]: [apiError(401, "invalid key sk-or-v1-SECRET")] });
      const err = (await failure(h.router.generate("chat", PARAMS))) as AllModelsFailedError;
      expect(err.message).toContain(A);
      expect(err.message).not.toContain("SECRET");
    });
  });

  it("throws BudgetExhaustedError without calling any model when the budget is empty", async () => {
    await runInDurableObject(stub(), async (_agent: CepotAgent, state) => {
      const h = harness(state, { [A]: [{ text: "x" }], [B]: [{ text: "y" }] }, new SubrequestBudget(0));
      await expect(h.router.generate("chat", PARAMS)).rejects.toBeInstanceOf(BudgetExhaustedError);
      expect(h.factory).not.toHaveBeenCalled();
      expect(h.calls(A) + h.calls(B)).toBe(0);
      expect(h.usage.today()).toEqual([]);
    });
  });

  it("stops with BudgetExhaustedError when the budget runs out between attempts", async () => {
    await runInDurableObject(stub(), async (_agent: CepotAgent, state) => {
      const h = harness(state, { [A]: [apiError(503, "overloaded")], [B]: [{ text: "y" }] }, new SubrequestBudget(1));
      await expect(h.router.generate("chat", PARAMS)).rejects.toBeInstanceOf(BudgetExhaustedError);
      expect(h.calls(A)).toBe(1);
      expect(h.calls(B)).toBe(0);
    });
  });

  it("skips a model with a missing key without spending budget on it", async () => {
    await runInDurableObject(stub(), async (_agent: CepotAgent, state) => {
      const h = harness(state, { [A]: "missing", [B]: [{ text: "dari B" }] });
      const { spec } = await h.router.generate("chat", PARAMS);
      expect(spec).toEqual(parseModelSpec(B));
      expect(h.budget.spent).toBe(1);
      // No request went out for A, so nothing is counted against its daily usage.
      expect(h.usage.today()).toEqual([{ provider: "workers-ai", calls: 1, failures: 0 }]);
    });
  });

  it("counts missing keys toward allQuota", async () => {
    await runInDurableObject(stub(), async (_agent: CepotAgent, state) => {
      const neurons = "4006: daily free allocation used";
      const h = harness(state, { [A]: "missing", [B]: [new Error(neurons)] });
      const err = (await failure(h.router.generate("chat", PARAMS))) as AllModelsFailedError;
      expect(err.failures.map((f) => f.kind)).toEqual(["missing_key", "quota_exhausted"]);
      expect(err.allQuota).toBe(true);
    });
  });

  it("rethrows a BudgetExhaustedError from inside the call as-is instead of falling back", async () => {
    await runInDurableObject(stub(), async (_agent: CepotAgent, state) => {
      const refused = new BudgetExhaustedError();
      const h = harness(state, { [A]: [refused], [B]: [{ text: "y" }] });
      await expect(h.router.generate("chat", PARAMS)).rejects.toBe(refused);
      expect(h.calls(B)).toBe(0);
      expect(h.usage.today()).toEqual([]);
    });
  });

  it("unwraps a BudgetExhaustedError that a provider wrapped as the cause of an APICallError", async () => {
    await runInDurableObject(stub(), async (_agent: CepotAgent, state) => {
      // workers-ai-provider wraps whatever binding.run throws in an APICallError with `cause`.
      const refused = new BudgetExhaustedError();
      const h = harness(state, { [B]: [apiError(undefined, "", { message: refused.message, cause: refused })], [A]: [{ text: "y" }] });
      await expect(h.router.generate("chat", PARAMS)).rejects.toBe(refused);
      expect(h.calls(A)).toBe(0);
    });
  });

  it.each([
    ["chat", 1500],
    ["writing", 4096],
    ["background", 800],
  ] as [Role, number][])("asks %s models for at most %i output tokens, with no SDK retries", async (role, tokens) => {
    expect(ROLE_MAX_TOKENS[role]).toBe(tokens);
    await runInDurableObject(stub(), async (_agent: CepotAgent, state) => {
      const h = harness(state, { [A]: [{ text: "ok" }] });
      await h.router.generate(role, PARAMS);
      const options = h.models.get(A)!.doGenerateCalls[0]!;
      expect(options.maxOutputTokens).toBe(tokens);
      expect(options.abortSignal).toBeInstanceOf(AbortSignal);
      expect(options.prompt[0]).toEqual({ role: "system", content: "Kamu Cepot." });
    });
  });

  it("returns a single step's tool calls without running anything", async () => {
    await runInDurableObject(stub(), async (_agent: CepotAgent, state) => {
      const h = harness(state, { [A]: [{ toolCalls: [{ name: "remember", input: { text: "suka kopi" } }] }] });
      const tools = { remember: tool({ description: "Remember a fact", inputSchema: z.object({ text: z.string() }) }) };
      const { result } = await h.router.generate("chat", { ...PARAMS, tools });
      expect(result.toolCalls.map((c) => [c.toolName, c.input])).toEqual([["remember", { text: "suka kopi" }]]);
      expect(h.calls(A)).toBe(1);
    });
  });

  it("with the real factory, spends exactly one subrequest through the counting fetch", async () => {
    await runInDurableObject(stub(), async (_agent: CepotAgent, state) => {
      const budget = new SubrequestBudget();
      const inner = vi.fn(async () =>
        Response.json({
          id: "c1",
          object: "chat.completion",
          created: 0,
          model: "m",
          choices: [{ index: 0, message: { role: "assistant", content: "dari compat" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
        }),
      );
      const config = {
        providerKeys: { openaiCompatible: { baseURL: "https://compat.invalid/v1", free: true } },
      } as unknown as CepotConfig;
      const factory = createModelFactory(config, { fetch: countingFetch(budget, inner as unknown as typeof fetch) });
      const chat = [parseModelSpec("openrouter/a:free"), parseModelSpec("openai-compatible/m")];
      const router = new ModelRouter({
        factory,
        roles: { chat, writing: chat, background: chat },
        budget,
        usage: new UsageStore(state.storage.sql, () => NOW),
      });
      const { result, spec } = await router.generate("chat", PARAMS);
      expect(spec).toEqual(parseModelSpec("openai-compatible/m"));
      expect(result.text).toBe("dari compat");
      expect(inner).toHaveBeenCalledTimes(1);
      expect(budget.spent).toBe(1);
    });
  });

  it("calls a roles function on every generate, so a /model change applies to the next step", async () => {
    await runInDurableObject(stub(), async (_agent: CepotAgent, state) => {
      const asked: string[] = [];
      let chat = [parseModelSpec(A)];
      const router = new ModelRouter({
        factory: (spec) => {
          asked.push(formatModelSpec(spec));
          return scriptedModel([{ text: "ok" }]);
        },
        roles: () => ({ chat, writing: chat, background: chat }),
        budget: new SubrequestBudget(),
        usage: new UsageStore(state.storage.sql, () => NOW),
      });
      await router.generate("chat", PARAMS);
      chat = [parseModelSpec(B)];
      await router.generate("chat", PARAMS);
      expect(asked).toEqual([A, B]);
    });
  });

  it("awaits the pacer before each attempt, spacing two models of the same provider", async () => {
    vi.useFakeTimers();
    try {
      const pacer = new ProviderPacer({ openrouter: 1 }); // 60s between openrouter calls
      const usage = { record: vi.fn() } as unknown as UsageStore;
      const a = "openrouter/a:free";
      const a2 = "openrouter/b:free";
      const models = new Map<string, MockLanguageModelV4>();
      models.set(a, scriptedModel([apiError(429, "slow")]));
      models.set(a2, scriptedModel([{ text: "dari a2" }]));
      const router = new ModelRouter({
        factory: (spec) => models.get(formatModelSpec(spec))!,
        roles: { chat: [parseModelSpec(a), parseModelSpec(a2)], writing: [], background: [] },
        budget: new SubrequestBudget(),
        usage,
        pacer,
      });

      const t = Date.now();
      const pending = router.generate("chat", PARAMS);
      await vi.advanceTimersByTimeAsync(0); // let the first attempt schedule its timer
      await vi.advanceTimersByTimeAsync(60_000);
      const { spec } = await pending;

      expect(spec).toEqual(parseModelSpec(a2));
      expect(Date.now() - t).toBeGreaterThanOrEqual(55_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not delay a different provider", async () => {
    vi.useFakeTimers();
    try {
      const pacer = new ProviderPacer({ openrouter: 1 });
      const usage = { record: vi.fn() } as unknown as UsageStore;
      const a = "openrouter/a:free";
      const b = "workers-ai/@cf/b";
      const models = new Map<string, MockLanguageModelV4>();
      models.set(a, scriptedModel([apiError(429, "slow")]));
      models.set(b, scriptedModel([{ text: "dari b" }]));
      const router = new ModelRouter({
        factory: (spec) => models.get(formatModelSpec(spec))!,
        roles: { chat: [parseModelSpec(a), parseModelSpec(b)], writing: [], background: [] },
        budget: new SubrequestBudget(),
        usage,
        pacer,
      });

      const t = Date.now();
      const { spec } = await router.generate("chat", PARAMS);

      expect(spec).toEqual(parseModelSpec(b));
      expect(Date.now() - t).toBeLessThan(1_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it("passes each attempt's provider to the pacer", async () => {
    const waits: ProviderId[] = [];
    const pacer: Pacer = {
      wait: async (provider) => {
        waits.push(provider);
      },
    };
    const usage = { record: vi.fn() } as unknown as UsageStore;
    const models = new Map<string, MockLanguageModelV4>();
    models.set(A, scriptedModel([apiError(429, "slow")]));
    models.set(B, scriptedModel([{ text: "dari B" }]));
    const router = new ModelRouter({
      factory: (spec) => models.get(formatModelSpec(spec))!,
      roles: { chat: [parseModelSpec(A), parseModelSpec(B)], writing: [], background: [] },
      budget: new SubrequestBudget(),
      usage,
      pacer,
    });

    await router.generate("chat", PARAMS);

    expect(waits).toEqual(["openrouter", "workers-ai"]);
  });
});

describe("createDeps", () => {
  it("wires a real ProviderPacer so production paces each provider", async () => {
    await runInDurableObject(stub(), async (_agent: CepotAgent, state) => {
      const deps = createDeps(env as unknown as Env, new SubrequestBudget(), state.storage.sql);
      expect(deps.router.pacer).toBeInstanceOf(ProviderPacer);
    });
  });
});

describe("classifyModelError", () => {
  const timeout = new DOMException("The operation timed out.", "TimeoutError");
  const abort = new DOMException("The operation was aborted.", "AbortError");
  const cases: [string, unknown, FailureKind][] = [
    ["OpenRouter free-models-per-day", apiError(429, "Rate limit exceeded: free-models-per-day. Add 10 credits"), "quota_exhausted"],
    ["a 429 that says daily", apiError(429, "daily limit reached"), "quota_exhausted"],
    ["Workers AI 4006", new Error("4006: you have used up your daily free allocation"), "quota_exhausted"],
    ["neurons", apiError(undefined, "", { message: "out of neurons" }), "quota_exhausted"],
    ["a plain 429", apiError(429, "temporarily rate-limited upstream"), "rate_limited"],
    ["rate limit text without a status", new Error("Rate limit exceeded"), "rate_limited"],
    ["rate-limit text", new Error("hit a rate-limit"), "rate_limited"],
    ["500", apiError(500), "unavailable"],
    ["503", apiError(503, "no healthy upstream"), "unavailable"],
    ["timeout", timeout, "unavailable"],
    ["abort", abort, "unavailable"],
    ["fetch failed", new TypeError("fetch failed"), "unavailable"],
    ["cannot connect", apiError(undefined, "", { message: "Cannot connect to API: ECONNRESET" }), "unavailable"],
    ["network code in the cause", new Error("socket hang up", { cause: Object.assign(new Error("reset"), { code: "ECONNRESET" }) }), "unavailable"],
    ["400", apiError(400, "messages: invalid"), "bad_request"],
    ["missing key", new MissingProviderKeyError("anthropic"), "missing_key"],
    ["404", apiError(404, "no such model"), "other"],
    ["an unknown error", new Error("model returned nonsense"), "other"],
    ["a non-error", "boom", "other"],
  ];

  it.each(cases)("%s", (_name, err, kind) => {
    expect(classifyModelError(err)).toBe(kind);
  });
});

describe("AllModelsFailedError", () => {
  it("is not allQuota when no model was tried", () => {
    expect(new AllModelsFailedError([]).allQuota).toBe(false);
  });
});
