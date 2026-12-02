import { describe, it, expect, vi } from "vitest";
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
  };
}

const fakeFetch = vi.fn(async () => new Response("{}")) as unknown as typeof fetch;
const fakeAi = { run: vi.fn() } as unknown as Ai;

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
