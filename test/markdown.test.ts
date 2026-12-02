import { describe, it, expect } from "vitest";
import { toTelegramHtml } from "../src/telegram/markdown";

describe("toTelegramHtml", () => {
  it("converts bold and escapes raw HTML", () => {
    expect(toTelegramHtml("**Slide 1** <script>")).toBe("<b>Slide 1</b> &lt;script&gt;");
  });

  it("escapes ampersands and raw tags, even inside formatting", () => {
    expect(toTelegramHtml("a & b <b>x</b>")).toBe("a &amp; b &lt;b&gt;x&lt;/b&gt;");
    expect(toTelegramHtml("**<img src=x onerror=1>**")).toBe("<b>&lt;img src=x onerror=1&gt;</b>");
  });

  it("converts italics with * and _", () => {
    expect(toTelegramHtml("*miring* dan _juga_")).toBe("<i>miring</i> dan <i>juga</i>");
  });

  it("converts __bold__", () => expect(toTelegramHtml("__tebal__")).toBe("<b>tebal</b>"));

  it("does not italicize snake_case or arithmetic", () => {
    expect(toTelegramHtml("pakai snake_case_name di sini")).toBe("pakai snake_case_name di sini");
    expect(toTelegramHtml("2 * 3 * 4")).toBe("2 * 3 * 4");
  });

  it("converts inline code and leaves its content literal", () => {
    expect(toTelegramHtml("pakai `a < b **x**`")).toBe("pakai <code>a &lt; b **x**</code>");
  });

  it("converts fenced blocks to pre, dropping the language tag and keeping content literal", () => {
    expect(toTelegramHtml("```ts\nconst a = 1 < 2;\n**x**\n```")).toBe("<pre>const a = 1 &lt; 2;\n**x**</pre>");
    expect(toTelegramHtml("sebelum\n```\nkode\n```\nsesudah")).toBe("sebelum\n<pre>kode</pre>\nsesudah");
  });

  it("closes an unterminated fence", () => {
    expect(toTelegramHtml("```\nkode")).toBe("<pre>kode</pre>");
  });

  it("converts https links", () => {
    expect(toTelegramHtml("[Cepot](https://example.com/a?x=1&y=2)")).toBe(
      '<a href="https://example.com/a?x=1&amp;y=2">Cepot</a>',
    );
  });

  it("keeps links with other schemes as text, never as <a>", () => {
    for (const md of [
      "[x](javascript:alert(1))",
      "[x](http://example.com)",
      "[x](data:text/html,hi)",
      "[x](JAVASCRIPT:alert(1))",
      "[x]( javascript:alert(1))",
      "[x](tg://user?id=1)",
    ]) {
      expect(toTelegramHtml(md)).not.toContain("<a");
    }
    expect(toTelegramHtml("[x](javascript:alert(1))")).toContain("x");
  });

  it("cannot break out of the href attribute", () => {
    const html = toTelegramHtml('[x](https://e.com/"onclick="y)');
    expect(html).not.toContain("<a");
    expect(toTelegramHtml('[x](https://e.com/a"b)')).not.toMatch(/<a [^>]*"[^>]*"[^>]*"/);
  });

  it("converts headings to bold lines", () => {
    expect(toTelegramHtml("# Judul")).toBe("<b>Judul</b>");
    expect(toTelegramHtml("###### Kecil\nisi")).toBe("<b>Kecil</b>\nisi");
    expect(toTelegramHtml("####### tujuh")).toBe("####### tujuh");
  });

  it("converts list markers to bullets", () => {
    expect(toTelegramHtml("- satu\n- dua")).toBe("• satu\n• dua");
    expect(toTelegramHtml("* satu\n  * bersarang")).toBe("• satu\n  • bersarang");
  });

  it("leaves a plain string alone", () => expect(toTelegramHtml("halo dunia")).toBe("halo dunia"));

  it("produces balanced tags for bold nested with italics", () => {
    const html = toTelegramHtml("**tebal *miring* lagi**");
    expect((html.match(/<b>/g) ?? []).length).toBe((html.match(/<\/b>/g) ?? []).length);
    expect((html.match(/<i>/g) ?? []).length).toBe((html.match(/<\/i>/g) ?? []).length);
  });
});
