import { generateText } from "ai";
import { beforeEach, describe, it, expect, vi } from "vitest";
import { countingAi, countingFetch, SubrequestBudget } from "../src/runtime/budget";
import type { CepotConfig } from "../src/config";
import { createModelFactory, MissingProviderKeyError } from "../src/models/providers";

function config(providerKeys: CepotConfig["providerKeys"] = {}): CepotConfig {
  return {
    telegramToken: "t",
    webhookSecretToken: "s",
    webhookPathSecret: "p",
    ownerId: 1,
    helperIds: [],
    telegramApiBase: "https://api.telegram.org",
    providerKeys,
    allowPaidModels: false,
    openRouterDailyCap: 50,
    pack: "general",
    language: "id",
  };
}

// Fresh fakes per test, so call counts never depend on test order.
let fakeFetch: typeof fetch & ReturnType<typeof vi.fn>;
let fakeAi: Ai & { run: ReturnType<typeof vi.fn> };
beforeEach(() => {
  fakeFetch = vi.fn(async () => new Response("{}")) as never;
  fakeAi = { run: vi.fn() } as never;
});

describe("createModelFactory", () => {
  it("does not throw when created with no keys at all", () => {
    expect(() => createModelFactory(config(), { fetch: fakeFetch })).not.toThrow();
  });

  it("throws MissingProviderKeyError lazily, naming the provider and no key value", () => {
    const factory = createModelFactory(config(), { fetch: fakeFetch });
    let err: unknown;
    try {
      factory({ provider: "openrouter", model: "x:free" });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(MissingProviderKeyError);
    expect((err as MissingProviderKeyError).provider).toBe("openrouter");
    expect((err as Error).message).toContain("openrouter");
  });

  it("never puts a key value in the message", () => {
    const factory = createModelFactory(config({ openrouter: "sk-or-secret" }), { fetch: fakeFetch });
    expect(() => factory({ provider: "anthropic", model: "m" })).toThrow(MissingProviderKeyError);
    try {
      factory({ provider: "anthropic", model: "m" });
    } catch (e) {
      expect((e as Error).message).not.toContain("sk-or-secret");
    }
  });

  it("returns a model for openrouter with a key", () => {
    const factory = createModelFactory(config({ openrouter: "sk-or-t" }), { fetch: fakeFetch });
    const model = factory({ provider: "openrouter", model: "x:free" }) as { modelId: string };
    expect(model.modelId).toBe("x:free");
    expect(fakeFetch).not.toHaveBeenCalled();
  });

  it("returns models for anthropic, openai and google with keys", () => {
    const factory = createModelFactory(
      config({ anthropic: "a", openai: "o", google: "g" }),
      { fetch: fakeFetch },
    );
    expect((factory({ provider: "anthropic", model: "claude-x" }) as { modelId: string }).modelId).toBe("claude-x");
    expect((factory({ provider: "openai", model: "gpt-x" }) as { modelId: string }).modelId).toBe("gpt-x");
    expect((factory({ provider: "google", model: "gemini-x" }) as { modelId: string }).modelId).toBe("gemini-x");
  });

  it("throws for google when only another key is set", () => {
    const factory = createModelFactory(config({ anthropic: "a" }), { fetch: fakeFetch });
    expect(() => factory({ provider: "google", model: "g" })).toThrow(MissingProviderKeyError);
  });

  it("workers-ai without a binding throws MissingProviderKeyError", () => {
    const factory = createModelFactory(config(), { fetch: fakeFetch });
    try {
      factory({ provider: "workers-ai", model: "@cf/meta/llama-3.1-8b-instruct" });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(MissingProviderKeyError);
      expect((e as MissingProviderKeyError).provider).toBe("workers-ai");
    }
  });

  it("workers-ai with a binding returns a model without calling it", () => {
    const factory = createModelFactory(config(), { fetch: fakeFetch, ai: fakeAi });
    const model = factory({ provider: "workers-ai", model: "@cf/meta/llama-3.1-8b-instruct" }) as { modelId: string };
    expect(model.modelId).toBe("@cf/meta/llama-3.1-8b-instruct");
    expect(fakeAi.run).not.toHaveBeenCalled();
  });

  it("openai-compatible needs a baseURL; its apiKey is optional", () => {
    const missing = createModelFactory(config(), { fetch: fakeFetch });
    expect(() => missing({ provider: "openai-compatible", model: "m" })).toThrow(MissingProviderKeyError);

    const keyless = createModelFactory(
      config({ openaiCompatible: { baseURL: "http://localhost:11434/v1", free: true } }),
      { fetch: fakeFetch },
    );
    expect((keyless({ provider: "openai-compatible", model: "llama3" }) as { modelId: string }).modelId).toBe("llama3");
  });
});

describe("providers call the counting fetch and binding", () => {
  const chatCompletion = () =>
    Response.json({
      id: "c1",
      object: "chat.completion",
      created: 1,
      model: "x",
      choices: [{ index: 0, message: { role: "assistant", content: "hai" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    });

  async function callOnce(model: ReturnType<ReturnType<typeof createModelFactory>>): Promise<void> {
    // A failed call is fine: the subrequest is spent either way.
    await generateText({ model, prompt: "halo", maxRetries: 0 }).catch(() => {});
  }

  for (const [name, spec, keys] of [
    ["openrouter", { provider: "openrouter", model: "x:free" }, { openrouter: "k" }],
    ["openai", { provider: "openai", model: "gpt-x" }, { openai: "k" }],
    ["anthropic", { provider: "anthropic", model: "claude-x" }, { anthropic: "k" }],
  ] as const) {
    it(`${name} requests go through countingFetch`, async () => {
      const budget = new SubrequestBudget();
      const inner = vi.fn(async () => chatCompletion());
      const factory = createModelFactory(config(keys), {
        fetch: countingFetch(budget, inner as unknown as typeof fetch),
        ai: countingAi(budget, fakeAi),
      });
      await callOnce(factory(spec));
      expect(inner).toHaveBeenCalledTimes(1);
      expect(budget.spent).toBe(1);
    });
  }

  it("workers-ai requests go through countingAi", async () => {
    const budget = new SubrequestBudget();
    const ai = { run: vi.fn(async () => ({ response: "hai" })) } as unknown as Ai;
    const factory = createModelFactory(config(), {
      fetch: countingFetch(budget, vi.fn() as unknown as typeof fetch),
      ai: countingAi(budget, ai),
    });
    await callOnce(factory({ provider: "workers-ai", model: "@cf/x" }));
    expect(ai.run).toHaveBeenCalledTimes(1);
    expect(budget.spent).toBe(1);
  });
});
