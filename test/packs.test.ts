import { describe, expect, it } from "vitest";
import { parseOnboarding, parseSkill } from "../src/packs/parse";
import { loadPack } from "../src/packs/registry";
import { BRAND_FIELDS } from "../src/packs/types";

describe("parseSkill", () => {
  const SKILL = `# Ide Konten\n> Campuran ide mingguan.\n\n## Cara pakai\nTulis 10 ide.\n`;

  it("parses a skill title, description and body", () => {
    expect(parseSkill("content-ideas", SKILL)).toEqual({
      name: "content-ideas",
      description: "Campuran ide mingguan.",
      body: "## Cara pakai\nTulis 10 ide.",
    });
  });

  it("rejects a skill without a title or a description", () => {
    expect(() => parseSkill("x", "no title")).toThrow(/x/);
    expect(() => parseSkill("x", "# Title\n\nbody")).toThrow(/x/);
  });
});

describe("parseOnboarding", () => {
  const ONB = `# Onboarding\n\nKenalan dulu ya.\n\n## story\nSiapa kamu?\n\n## voice\nGaya bicara?\n`;

  it("parses onboarding intro and questions in order", () => {
    expect(parseOnboarding(ONB)).toEqual({
      intro: "Kenalan dulu ya.",
      questions: [
        { key: "story", prompt: "Siapa kamu?" },
        { key: "voice", prompt: "Gaya bicara?" },
      ],
    });
  });

  it("rejects unknown, duplicate or empty onboarding questions", () => {
    expect(() => parseOnboarding("# T\nintro\n## nope\nq")).toThrow(/nope/);
    expect(() => parseOnboarding("# T\nintro\n## story\nq\n## story\nr")).toThrow(/story/);
    expect(() => parseOnboarding("# T\nintro\n## story\n")).toThrow(/story/);
  });
});

describe("loadPack", () => {
  it("loads both packs and their metadata", () => {
    const g = loadPack("general");
    expect(g.meta).toEqual({ name: "general", language: "id", timezone: "Asia/Jakarta", briefTime: "07:00" });
    expect(g.skills).toEqual([]);
    const u = loadPack("umroh-consultant");
    expect(u.meta.name).toBe("umroh-consultant");
    expect(u.skills.map((s) => s.name).sort()).toEqual([
      "carousel-writer", "content-ideas", "follow-up-message", "video-script",
    ]);
    expect(u.skills.every((s) => s.description.length > 0 && s.body.length > 0)).toBe(true);
    expect(u.checklist.length).toBeGreaterThan(0);
    expect(u.paymentStages.map((s) => s.key)).toEqual(["dp", "pelunasan"]);
  });

  it("validates the umroh checklist and payment-stage shapes", () => {
    const u = loadPack("umroh-consultant");
    expect(u.checklist.every((item) => item.key.length > 0 && item.label.length > 0)).toBe(true);
    expect(u.paymentStages).toEqual([
      { key: "dp", label: "DP", due: "at_booking" },
      { key: "pelunasan", label: "Pelunasan", due: { daysBeforeDeparture: 30 } },
    ]);
  });

  it("asks only brand fields during onboarding, in every pack", () => {
    for (const name of ["general", "umroh-consultant"] as const) {
      const pack = loadPack(name);
      expect(pack.onboarding.intro.length).toBeGreaterThan(0);
      expect(pack.onboarding.questions.length).toBeGreaterThan(0);
      expect(pack.onboarding.questions.every((q) => BRAND_FIELDS.includes(q.key))).toBe(true);
      expect(pack.system.length).toBeGreaterThan(0);
    }
  });

  it("does not mandate a fixed reply language in the pack system text", () => {
    for (const name of ["general", "umroh-consultant"] as const) {
      expect(loadPack(name).system).not.toMatch(/bahasa indonesia/i);
    }
  });

  it("names the available packs for an unknown name", () => {
    expect(() => loadPack("nope")).toThrow(/general, umroh-consultant/);
  });
});
