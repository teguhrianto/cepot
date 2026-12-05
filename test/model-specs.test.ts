import { describe, it, expect } from "vitest";
import {
  DEFAULT_ROLE_MODELS,
  formatModelSpec,
  isFreeModel,
  loadRoleModels,
  parseModelSpec,
} from "../src/models/specs";

const opts = { allowPaid: false, openaiCompatibleFree: false };

describe("parseModelSpec / formatModelSpec", () => {
  it("splits on the first slash only", () => {
    expect(parseModelSpec("openrouter/nvidia/x:free")).toEqual({ provider: "openrouter", model: "nvidia/x:free" });
    expect(parseModelSpec("workers-ai/@cf/meta/llama")).toEqual({ provider: "workers-ai", model: "@cf/meta/llama" });
  });

  it("round-trips through formatModelSpec", () => {
    const s = "openrouter/nvidia/x:free";
    expect(formatModelSpec(parseModelSpec(s))).toBe(s);
  });

  it("throws an error naming an unknown provider", () => {
    expect(() => parseModelSpec("foo/x")).toThrow(/foo/);
  });

  it("throws on a spec with no slash or an empty model", () => {
    expect(() => parseModelSpec("justmodel")).toThrow(/justmodel/);
    expect(() => parseModelSpec("openrouter/")).toThrow(/openrouter\//);
  });
});

describe("isFreeModel", () => {
  const o = { openaiCompatibleFree: false, googleFree: false };
  it("treats :free OpenRouter and Workers AI as free", () => {
    expect(isFreeModel({ provider: "openrouter", model: "a:free" }, o)).toBe(true);
    expect(isFreeModel({ provider: "workers-ai", model: "@cf/x" }, o)).toBe(true);
  });
  it("treats other OpenRouter models and paid providers as not free", () => {
    expect(isFreeModel({ provider: "openrouter", model: "a" }, o)).toBe(false);
    expect(isFreeModel({ provider: "anthropic", model: "claude-x" }, o)).toBe(false);
    expect(isFreeModel({ provider: "openai", model: "x" }, o)).toBe(false);
    expect(isFreeModel({ provider: "google", model: "x" }, o)).toBe(false);
  });
  it("lets the option decide for openai-compatible", () => {
    expect(isFreeModel({ provider: "openai-compatible", model: "x" }, { openaiCompatibleFree: true })).toBe(true);
    expect(isFreeModel({ provider: "openai-compatible", model: "x" }, { openaiCompatibleFree: false })).toBe(false);
  });
  it("treats groq and nvidia as free and honours googleFree", () => {
    const free = { openaiCompatibleFree: false, googleFree: true };
    expect(isFreeModel({ provider: "groq", model: "openai/gpt-oss-120b" }, free)).toBe(true);
    expect(isFreeModel({ provider: "nvidia", model: "nvidia/nemotron-3-ultra" }, free)).toBe(true);
    expect(isFreeModel({ provider: "google", model: "gemini-3.8-flash" }, free)).toBe(true);
    expect(isFreeModel({ provider: "google", model: "x" }, { openaiCompatibleFree: false, googleFree: false })).toBe(false);
  });
});

describe("DEFAULT_ROLE_MODELS", () => {
  it("are all free", () => {
    for (const list of Object.values(DEFAULT_ROLE_MODELS)) {
      expect(list.length).toBeGreaterThan(0);
      for (const m of list) expect(isFreeModel(m, { openaiCompatibleFree: false })).toBe(true);
    }
  });
});

describe("loadRoleModels", () => {
  it("returns the defaults for null, with nothing dropped", () => {
    const r = loadRoleModels(null, opts);
    expect(r.roles).toEqual(DEFAULT_ROLE_MODELS);
    expect(r.dropped).toEqual([]);
  });

  it("drops paid specs when allowPaid is false and falls back per missing role", () => {
    const r = loadRoleModels(JSON.stringify({ chat: ["anthropic/claude-x", "workers-ai/@cf/a"] }), opts);
    expect(r.roles.chat).toEqual([{ provider: "workers-ai", model: "@cf/a" }]);
    expect(r.dropped).toEqual([{ provider: "anthropic", model: "claude-x" }]);
    expect(r.roles.writing).toEqual(DEFAULT_ROLE_MODELS.writing);
    expect(r.roles.background).toEqual(DEFAULT_ROLE_MODELS.background);
  });

  it("keeps paid specs when allowPaid is true", () => {
    const r = loadRoleModels(JSON.stringify({ chat: ["anthropic/claude-x", "workers-ai/@cf/a"] }), { ...opts, allowPaid: true });
    expect(r.roles.chat).toHaveLength(2);
    expect(r.dropped).toEqual([]);
  });

  it("falls back to the role defaults when filtering empties a role, still reporting the dropped specs", () => {
    const r = loadRoleModels(JSON.stringify({ chat: ["anthropic/claude-x"] }), opts);
    expect(r.roles.chat).toEqual(DEFAULT_ROLE_MODELS.chat);
    expect(r.dropped).toEqual([{ provider: "anthropic", model: "claude-x" }]);
  });

  it("falls back to the defaults on invalid JSON or a non-object value", () => {
    for (const bad of ["{not json", "[]", "\"x\"", "42", "null"]) {
      const r = loadRoleModels(bad, opts);
      expect(r.roles).toEqual(DEFAULT_ROLE_MODELS);
      expect(r.dropped).toEqual([]);
    }
  });

  it("skips invalid spec strings and non-array roles, keeping the valid ones", () => {
    const r = loadRoleModels(
      JSON.stringify({ chat: ["foo/x", 7, "workers-ai/@cf/a"], writing: "workers-ai/@cf/b", background: ["bogus"] }),
      opts,
    );
    expect(r.roles.chat).toEqual([{ provider: "workers-ai", model: "@cf/a" }]);
    expect(r.roles.writing).toEqual(DEFAULT_ROLE_MODELS.writing);
    expect(r.roles.background).toEqual(DEFAULT_ROLE_MODELS.background);
    expect(r.dropped).toEqual([]);
  });

  it("honours openaiCompatibleFree", () => {
    const stored = JSON.stringify({ chat: ["openai-compatible/m", "workers-ai/@cf/a"] });
    expect(loadRoleModels(stored, opts).roles.chat).toHaveLength(1);
    expect(loadRoleModels(stored, { ...opts, openaiCompatibleFree: true }).roles.chat).toHaveLength(2);
  });

  it("returns fresh copies so callers cannot mutate the defaults", () => {
    const r = loadRoleModels(null, opts);
    r.roles.chat.push({ provider: "workers-ai", model: "zzz" });
    expect(DEFAULT_ROLE_MODELS.chat.find((m) => m.model === "zzz")).toBeUndefined();
  });

  it("appends the default Workers AI spec to a role whose override has none", () => {
    const r = loadRoleModels(JSON.stringify({ chat: ["openrouter/x:free"] }), opts);
    const defaultWai = DEFAULT_ROLE_MODELS.chat.find((m) => m.provider === "workers-ai")!;
    expect(r.roles.chat).toEqual([{ provider: "openrouter", model: "x:free" }, defaultWai]);
    expect(r.roles.writing).toEqual(DEFAULT_ROLE_MODELS.writing);
  });

  it("does not duplicate a Workers AI entry that is already there", () => {
    const r = loadRoleModels(JSON.stringify({ chat: ["workers-ai/@cf/a", "openrouter/x:free"] }), opts);
    expect(r.roles.chat).toEqual([
      { provider: "workers-ai", model: "@cf/a" },
      { provider: "openrouter", model: "x:free" },
    ]);
  });

  it("appends after the paid filter, so a paid-only override ends on the defaults", () => {
    const r = loadRoleModels(JSON.stringify({ background: ["openrouter/y:free", "anthropic/c"] }), opts);
    const defaultWai = DEFAULT_ROLE_MODELS.background.find((m) => m.provider === "workers-ai")!;
    expect(r.roles.background).toEqual([{ provider: "openrouter", model: "y:free" }, defaultWai]);
  });
});
