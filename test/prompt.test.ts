import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, it, expect } from "vitest";
import type { CepotAgent } from "../src/agent/cepot-agent";
import { BrandStore, type BrandProfile } from "../src/brand/store";
import { BRAND_BLOCK_MAX_CHARS, buildSystemPrompt } from "../src/packs/prompt";
import { loadPack } from "../src/packs/registry";

let n = 0;
const stub = () => env.CEPOT.getByName(`prompt-test-${n++}`);
const NOW = Date.UTC(2026, 11, 3, 10, 0, 0);
const TODAY = "2026-12-03";

const EMPTY: BrandProfile = {
  story: "",
  voice: "",
  audience: "",
  offers: "",
  pillars: "",
  wordsUse: "",
  wordsAvoid: "",
  voiceId: "",
  voiceStyle: "",
  updatedAt: 0,
};

const profile = (overrides: Partial<BrandProfile> = {}): BrandProfile => ({ ...EMPTY, ...overrides });

function withBrand(fn: (brand: BrandStore) => void): Promise<void> {
  return runInDurableObject(stub(), async (_agent: CepotAgent, state) => {
    fn(new BrandStore(state.storage.sql, () => NOW));
  });
}

describe("buildSystemPrompt", () => {
  it("puts the pack persona, core rules and skills before an empty brand", () =>
    withBrand((brand) => {
      const pack = loadPack("umroh-consultant");
      const prompt = buildSystemPrompt({ pack, brand: brand.get(), today: TODAY, language: "id" });
      expect(prompt).toContain(pack.system.trim());
      expect(prompt).toContain("content-ideas");
      expect(prompt).toContain("Bahasa Indonesia");
      expect(prompt).toContain("ask_user");
      expect(prompt).not.toContain("Profil brand:");
    }));

  it("uses the English core rules for language en", () =>
    withBrand((brand) => {
      const prompt = buildSystemPrompt({ pack: loadPack("umroh-consultant"), brand: brand.get(), today: TODAY, language: "en" });
      expect(prompt).toContain("English");
      expect(prompt).toContain("language the person used");
    }));

  it("adds a brand block with the non-empty fields after brand.update", () =>
    withBrand((brand) => {
      brand.update({ story: "Konsultan umroh", audience: "Ibu-ibu 35–55" });
      const prompt = buildSystemPrompt({ pack: loadPack("umroh-consultant"), brand: brand.get(), today: TODAY, language: "id" });
      expect(prompt).toContain("Profil brand:");
      expect(prompt).toContain("Konsultan umroh");
      expect(prompt).toContain("Ibu-ibu 35–55");
    }));

  it("caps the brand block at BRAND_BLOCK_MAX_CHARS with an ellipsis", () => {
    const prompt = buildSystemPrompt({
      pack: loadPack("umroh-consultant"),
      brand: profile({ story: "x".repeat(5000) }),
      today: TODAY,
      language: "id",
    });
    const block = prompt.slice(prompt.indexOf("Profil brand:"));
    expect(block.length).toBeLessThanOrEqual(BRAND_BLOCK_MAX_CHARS);
    expect(block.endsWith("…")).toBe(true);
  });

  it("keeps the general pack free of umroh wording", () =>
    withBrand((brand) => {
      const prompt = buildSystemPrompt({ pack: loadPack("general"), brand: brand.get(), today: TODAY, language: "id" });
      expect(prompt).not.toMatch(/umroh/i);
    }));
});