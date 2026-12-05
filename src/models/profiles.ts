import { parseModelSpec, type ModelSpec, type RoleModels } from "./specs";

export type ProfileId = "intelligence" | "volume";

/** The profile ids, in display order. */
export const PROFILE_NAMES: readonly ProfileId[] = ["intelligence", "volume"];

/** The profile a fresh install uses. */
export const DEFAULT_PROFILE: ProfileId = "intelligence";

export function isProfile(x: unknown): x is ProfileId {
  return x === "intelligence" || x === "volume";
}

const models = (...specs: string[]): ModelSpec[] => specs.map(parseModelSpec);

/**
 * The two routing profiles. Each role lists the models to try in order; the router falls back
 * down the list on any failure. Workers AI is the last resort for every role (spec §5.1).
 */
export const PROFILES: Record<ProfileId, RoleModels> = {
  intelligence: {
    chat: models(
      "google/gemini-3.8-flash",
      "groq/openai/gpt-oss-120b",
      "openrouter/nvidia/nemotron-3-ultra-550b-a55b:free",
      "workers-ai/@cf/meta/llama-3.3-70b-instruct-fp8-fast",
    ),
    writing: models(
      "google/gemini-3.8-flash",
      "groq/openai/gpt-oss-120b",
      "openrouter/nvidia/nemotron-3-ultra-550b-a55b:free",
      "workers-ai/@cf/meta/llama-3.3-70b-instruct-fp8-fast",
    ),
    background: models(
      "workers-ai/@cf/meta/llama-3.3-70b-instruct-fp8-fast",
      "workers-ai/@cf/openai/gpt-oss-120b",
    ),
  },
  volume: {
    chat: models(
      "workers-ai/@cf/openai/gpt-oss-120b",
      "google/gemini-3.5-flash-lite",
      "groq/openai/gpt-oss-120b",
      "openrouter/nvidia/nemotron-3.5-super-vl:free",
    ),
    writing: models(
      "workers-ai/@cf/openai/gpt-oss-120b",
      "groq/openai/gpt-oss-120b",
      "google/gemini-3.5-flash-lite",
    ),
    background: models(
      "workers-ai/@cf/meta/llama-3.3-70b-instruct-fp8-fast",
      "workers-ai/@cf/openai/gpt-oss-120b",
    ),
  },
};
