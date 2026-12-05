import type { LanguageModel } from "ai";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { createWorkersAI } from "workers-ai-provider";
import type { CepotConfig } from "../config";
import type { ModelSpec, ProviderId } from "./specs";

/** A provider's key, base URL or binding is not configured. The message names the provider, never a value. */
export class MissingProviderKeyError extends Error {
  constructor(readonly provider: ProviderId) {
    super(`provider ${provider} is not configured`);
    this.name = "MissingProviderKeyError";
  }
}

export type ModelFactory = (spec: ModelSpec) => LanguageModel;

/**
 * Builds AI SDK models from specs. `fetch` and `ai` are expected to be the budget-counting
 * versions; the factory does no counting itself. Missing configuration throws lazily, in the
 * factory call. Model objects are lazy, so nothing here touches the network.
 */
export function createModelFactory(config: CepotConfig, deps: { fetch: typeof fetch; ai?: Ai }): ModelFactory {
  const keys = config.providerKeys;
  const fetchImpl = deps.fetch;

  return (spec) => {
    switch (spec.provider) {
      case "workers-ai": {
        if (!deps.ai) throw new MissingProviderKeyError("workers-ai");
        return createWorkersAI({ binding: deps.ai })(spec.model);
      }
      case "openrouter": {
        if (!keys.openrouter) throw new MissingProviderKeyError("openrouter");
        return createOpenRouter({ apiKey: keys.openrouter, fetch: fetchImpl })(spec.model);
      }
      case "anthropic": {
        if (!keys.anthropic) throw new MissingProviderKeyError("anthropic");
        return createAnthropic({ apiKey: keys.anthropic, fetch: fetchImpl })(spec.model);
      }
      case "openai": {
        if (!keys.openai) throw new MissingProviderKeyError("openai");
        return createOpenAI({ apiKey: keys.openai, fetch: fetchImpl })(spec.model);
      }
      case "google": {
        if (!keys.google) throw new MissingProviderKeyError("google");
        return createGoogleGenerativeAI({ apiKey: keys.google, fetch: fetchImpl })(spec.model);
      }
      case "groq": {
        if (!keys.groq) throw new MissingProviderKeyError("groq");
        return createOpenAICompatible({
          name: "groq",
          baseURL: "https://api.groq.com/openai/v1",
          apiKey: keys.groq,
          fetch: fetchImpl,
        })(spec.model);
      }
      case "nvidia": {
        if (!keys.nvidia) throw new MissingProviderKeyError("nvidia");
        return createOpenAICompatible({
          name: "nvidia",
          baseURL: "https://integrate.api.nvidia.com/v1",
          apiKey: keys.nvidia,
          fetch: fetchImpl,
        })(spec.model);
      }
      case "openai-compatible": {
        const oc = keys.openaiCompatible;
        if (!oc?.baseURL) throw new MissingProviderKeyError("openai-compatible");
        return createOpenAICompatible({
          name: "openai-compatible",
          baseURL: oc.baseURL,
          apiKey: oc.apiKey,
          fetch: fetchImpl,
        })(spec.model);
      }
    }
  };
}
