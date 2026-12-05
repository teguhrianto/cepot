import { describe, it, expect } from "vitest";
import { DEFAULT_PROFILE, isProfile, PROFILE_NAMES, PROFILES } from "../src/models/profiles";
import { classifyRole, formatModelSpec, type Role } from "../src/models/specs";

const fmt = (role: Role) => PROFILE_NAMES.map((p) => [p, PROFILES[p][role].map(formatModelSpec)] as const);

describe("PROFILES", () => {
  it("intelligence leads chat with the openrouter nemotron ultra", () => {
    expect(PROFILES.intelligence.chat[0]).toEqual({
      provider: "openrouter",
      model: "nvidia/nemotron-3-ultra-550b-a55b:free",
    });
  });

  it("volume leads chat with workers-ai gpt-oss-120b", () => {
    expect(PROFILES.volume.chat[0]).toEqual({ provider: "workers-ai", model: "@cf/openai/gpt-oss-120b" });
  });

  it("has the approved intelligence order", () => {
    expect(PROFILES.intelligence.chat.map(formatModelSpec)).toEqual([
      "openrouter/nvidia/nemotron-3-ultra-550b-a55b:free",
      "workers-ai/@cf/meta/llama-3.3-70b-instruct-fp8-fast",
      "groq/openai/gpt-oss-120b",
    ]);
    expect(PROFILES.intelligence.writing.map(formatModelSpec)).toEqual([
      "google/gemini-3.8-flash",
      "groq/openai/gpt-oss-120b",
      "openrouter/nvidia/nemotron-3-ultra-550b-a55b:free",
      "workers-ai/@cf/meta/llama-3.3-70b-instruct-fp8-fast",
    ]);
    expect(PROFILES.intelligence.background.map(formatModelSpec)).toEqual([
      "workers-ai/@cf/meta/llama-3.3-70b-instruct-fp8-fast",
      "workers-ai/@cf/openai/gpt-oss-120b",
    ]);
  });

  it("has the approved volume order", () => {
    expect(PROFILES.volume.chat.map(formatModelSpec)).toEqual([
      "workers-ai/@cf/openai/gpt-oss-120b",
      "groq/openai/gpt-oss-120b",
      "openrouter/nvidia/nemotron-3.5-super-vl:free",
    ]);
    expect(PROFILES.volume.writing.map(formatModelSpec)).toEqual([
      "workers-ai/@cf/openai/gpt-oss-120b",
      "groq/openai/gpt-oss-120b",
      "google/gemini-3.5-flash-lite",
    ]);
    expect(PROFILES.volume.background.map(formatModelSpec)).toEqual([
      "workers-ai/@cf/meta/llama-3.3-70b-instruct-fp8-fast",
      "workers-ai/@cf/openai/gpt-oss-120b",
    ]);
  });

  it("keeps chat free of training providers (privacy)", () => {
    for (const profile of PROFILE_NAMES) {
      for (const spec of PROFILES[profile].chat) {
        expect(spec.provider).not.toBe("google");
        expect(spec.provider).not.toBe("nvidia");
      }
    }
    expect(PROFILES.intelligence.chat[0]).toEqual({
      provider: "openrouter",
      model: "nvidia/nemotron-3-ultra-550b-a55b:free",
    });
    expect(PROFILES.volume.chat[0]).toEqual({ provider: "workers-ai", model: "@cf/openai/gpt-oss-120b" });
  });

  it("keeps workers-ai as the last resort for every role in both profiles", () => {
    for (const [profile, specs] of fmt("chat")) {
      for (const list of [specs, PROFILES[profile].writing.map(formatModelSpec), PROFILES[profile].background.map(formatModelSpec)]) {
        expect(list.some((s) => s.startsWith("workers-ai/"))).toBe(true);
      }
    }
  });
});

describe("isProfile and DEFAULT_PROFILE", () => {
  it("accepts the two ids and rejects anything else", () => {
    expect(isProfile("intelligence")).toBe(true);
    expect(isProfile("volume")).toBe(true);
    expect(isProfile("nope")).toBe(false);
    expect(isProfile(undefined)).toBe(false);
    expect(isProfile(3)).toBe(false);
  });

  it("defaults to intelligence and lists both names", () => {
    expect(DEFAULT_PROFILE).toBe("intelligence");
    expect(PROFILE_NAMES).toEqual(["intelligence", "volume"]);
  });
});

describe("classifyRole", () => {
  it("returns writing for content keywords", () => {
    expect(classifyRole("bikinkan naskah video")).toBe("writing");
    expect(classifyRole("buat caption instagram")).toBe("writing");
    expect(classifyRole("konten carousel produk")).toBe("writing");
    expect(classifyRole("jadwalkan posting besok")).toBe("writing");
  });

  it("returns chat otherwise", () => {
    expect(classifyRole("halo apa kabar")).toBe("chat");
    expect(classifyRole("")).toBe("chat");
  });
});
