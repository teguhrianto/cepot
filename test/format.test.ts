import { describe, it, expect } from "vitest";
import { escapeHtml, splitMessage } from "../src/telegram/format";

describe("escapeHtml", () => {
  it("escapes &, < and >", () => {
    expect(escapeHtml("a<b>&c")).toBe("a&lt;b&gt;&amp;c");
  });
});

describe("splitMessage", () => {
  const lines = Array.from({ length: 100 }, (_, i) => String(i).padStart(3, "0").padEnd(100, "x"));
  const text = lines.join("\n");

  it("returns short text unchanged", () => {
    expect(splitMessage("halo")).toEqual(["halo"]);
  });

  it("splits long text on newlines into chunks of at most 4096", () => {
    const chunks = splitMessage(text);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((c) => c.length <= 4096)).toBe(true);
    expect(chunks.join("\n")).toBe(text);
    expect(chunks.every((c) => c.split("\n").every((line) => line.length === 100))).toBe(true);
  });

  it("hard-splits a single long word at the limit", () => {
    const word = "a".repeat(5000);
    expect(splitMessage(word)).toEqual(["a".repeat(4096), "a".repeat(904)]);
  });

  it("never ends a chunk inside an HTML tag", () => {
    const html = "a".repeat(4094) + "<i>x</i>";
    const chunks = splitMessage(html);
    expect(chunks[0]).toBe("a".repeat(4094));
    expect(chunks[1]).toBe("<i>x</i>");
    expect(chunks.some((c) => /<[^>]*$/.test(c))).toBe(false);
  });

  it("never produces empty or whitespace-only chunks", () => {
    expect(splitMessage("a".repeat(4096) + "\n")).toEqual(["a".repeat(4096)]);
    expect(splitMessage("a".repeat(4096) + " ")).toEqual(["a".repeat(4096)]);
    const chunks = splitMessage("\n".repeat(10) + "b".repeat(5000));
    expect(chunks.every((c) => c.trim() !== "")).toBe(true);
  });

  it("never cuts an HTML entity in half", () => {
    const text = "xx&lt;".repeat(900); // 4096 % 6 = 4, so a naive hard cut lands inside "&lt;"
    const chunks = splitMessage(text);
    expect(chunks.join("")).toBe(text);
    expect(chunks.some((c) => /&[^;]*$/.test(c))).toBe(false);
  });

  it("never cuts an emoji (surrogate pair) in half", () => {
    const text = "a" + "😀".repeat(3000);
    const chunks = splitMessage(text);
    expect(chunks.join("")).toBe(text);
    expect(chunks.some((c) => /[\uD800-\uDBFF]$/.test(c))).toBe(false);
  });

  it("does not send a tiny first chunk just because a newline comes early", () => {
    const chunks = splitMessage("Cepot aktif ✅\nKamu menulis: " + "kata ".repeat(1000));
    expect(chunks[0]!.length).toBeGreaterThanOrEqual(2048);
  });

  it("respects a custom limit", () => {
    expect(splitMessage("aa bb cc", 5)).toEqual(["aa bb", "cc"]);
  });
});
