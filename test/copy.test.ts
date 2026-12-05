import { describe, expect, it } from "vitest";
import { COPY, COPY_EN, getCopy } from "../src/agent/copy";

const TODAY = "2026-12-03";

describe("copy dictionaries", () => {
  it("have exactly the same keys", () => {
    expect(Object.keys(COPY_EN).sort()).toEqual(Object.keys(COPY).sort());
  });

  it("getCopy returns the dictionary for the language", () => {
    expect(getCopy("id")).toBe(COPY);
    expect(getCopy("en")).toBe(COPY_EN);
  });
});

describe("help", () => {
  it("names the command list in Indonesian", () => {
    expect(COPY.help).toContain("Perintah");
  });

  it("names the command list in English", () => {
    expect(COPY_EN.help).toContain("commands");
  });
});

describe("coreRules", () => {
  it("tell the model to match the person's language, falling back to Indonesian", () => {
    const rules = COPY.coreRules(TODAY);
    expect(rules).toContain("bahasa yang dipakai");
    expect(rules).toContain("Bahasa Indonesia");
  });

  it("tell the model to match the person's language, falling back to English", () => {
    const rules = COPY_EN.coreRules(TODAY);
    expect(rules).toContain("language the person used");
    expect(rules).toContain("English");
  });

  it("keep the non-persona rules and the script format in both languages", () => {
    for (const copy of [COPY, COPY_EN]) {
      const rules = copy.coreRules(TODAY);
      expect(rules).toContain(TODAY);
      expect(rules).toContain("ask_user");
      expect(rules).toContain("<br>");
      expect(rules).toContain("Visual:");
      expect(rules).toContain("VO:");
      expect(rules).not.toContain("Kamu Cepot");
    }
  });
});

describe("onboardingQuestion", () => {
  it("uses <b> for the counter, not markdown ** in Indonesian", () => {
    const html = COPY.onboardingQuestion(1, 3, "Siapa kamu?");
    expect(html).toContain("<b>");
    expect(html).not.toContain("**");
  });

  it("uses <b> for the counter, not markdown ** in English", () => {
    const html = COPY_EN.onboardingQuestion(1, 3, "Who are you?");
    expect(html).toContain("<b>");
    expect(html).not.toContain("**");
  });
});

describe("chosen", () => {
  it("uses the English question prefix and the English chosen label", () => {
    const html = COPY_EN.chosen("Coffee or tea?", "Tea");
    expect(html).toBe(`${COPY_EN.question("Coffee or tea?")}\n\nChosen: <b>Tea</b>`);
  });

  it("escapes the option in English", () => {
    expect(COPY_EN.chosen("Coffee or tea?", "<Tea>")).toContain("Chosen: <b>&lt;Tea&gt;</b>");
  });
});
