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

  describe("br tags", () => {
    it("turns <br>, <br/> and <br /> (any case) into newlines", () => {
      expect(toTelegramHtml("a<br>b<BR/>c<Br />d")).toBe("a\nb\nc\nd");
    });

    it("still escapes every other tag", () => {
      expect(toTelegramHtml("<script>x</script><br><a href=\"javascript:alert(1)\">k</a>")).toBe(
        '&lt;script&gt;x&lt;/script&gt;\n&lt;a href="javascript:alert(1)"&gt;k&lt;/a&gt;',
      );
      expect(toTelegramHtml("<br class=x>")).toBe("&lt;br class=x&gt;");
    });
  });

  describe("tables", () => {
    const TABLE = [
      "| Waktu | Visual / Aksi | Voice Over (VO) | SFX / Musik |",
      "|-------|---------------|-----------------|-------------|",
      "| 0.0 – 0.3 | Close-up mata tertutup. Cut cepat. | *(Tidak ada VO)* | Musik: *Nasyeed pelan* |",
      '| 1.0 – 3.5 | Montase "Ekspektasi":<br>1. Berjalan tenang.<br>2. Mengangkat tangan doa. | *"Di kepala kita: tawaf pertama."* | Musik: *Nasyeed penuh* |',
    ].join("\n");

    it("renders a GFM table as readable blocks", () => {
      const html = toTelegramHtml(TABLE);
      expect(html).not.toContain("|");
      expect(html).not.toMatch(/&lt;br|<br/i);
      expect(html).toBe(
        [
          "<b>0.0 – 0.3</b>",
          "Visual / Aksi: Close-up mata tertutup. Cut cepat.",
          "Voice Over (VO): <i>(Tidak ada VO)</i>",
          "SFX / Musik: Musik: <i>Nasyeed pelan</i>",
          "",
          "<b>1.0 – 3.5</b>",
          'Visual / Aksi: Montase "Ekspektasi":',
          "1. Berjalan tenang.",
          "2. Mengangkat tangan doa.",
          'Voice Over (VO): <i>"Di kepala kita: tawaf pertama."</i>',
          "SFX / Musik: Musik: <i>Nasyeed penuh</i>",
        ].join("\n"),
      );
    });

    it("skips empty cells and supports alignment and edge-less pipes", () => {
      expect(toTelegramHtml("A | B | C\n:--|:-:|--:\nx | | z")).toBe("<b>x</b>\nC: z");
    });

    it("keeps text around the table", () => {
      expect(toTelegramHtml("sebelum\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\nsesudah")).toBe(
        "sebelum\n\n<b>1</b>\nB: 2\n\nsesudah",
      );
    });

    it("escapes HTML inside cells", () => {
      const html = toTelegramHtml("| A | B |\n|---|---|\n| <script> | <br><a href=\"javascript:x\">k</a> |");
      expect(html).not.toContain("<script>");
      expect(html).not.toContain("<a ");
    });

    it("leaves a table inside a code fence untouched", () => {
      expect(toTelegramHtml("```\n| A | B |\n|---|---|\n| 1 | 2 |\n```")).toBe(
        "<pre>| A | B |\n|---|---|\n| 1 | 2 |</pre>",
      );
    });

    it("keeps a lone line with pipes as text", () => {
      expect(toTelegramHtml("pilih a | b | c")).toBe("pilih a | b | c");
      expect(toTelegramHtml("a | b\nbukan pemisah")).toBe("a | b\nbukan pemisah");
    });

    it("does not treat a mismatched separator as a table", () => {
      expect(toTelegramHtml("| A | B |\n|---|\n| 1 | 2 |")).toBe("| A | B |\n|---|\n| 1 | 2 |");
    });
  });

  it("keeps tags balanced on random input", () => {
    const parts = ["**", "*", "_", "__", "`", "|", "---", ":--", "\n", "<br>", "<b>", "</i>", "[a](https://x.y)", " ", "x", "# ", "- ", "```"];
    let seed = 12345;
    const rand = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    for (let n = 0; n < 2000; n++) {
      let input = "";
      for (let i = 0, len = 1 + Math.floor(rand() * 30); i < len; i++) input += parts[Math.floor(rand() * parts.length)];
      const html = toTelegramHtml(input);
      for (const tag of ["b", "i", "code", "pre", "a"]) {
        const open = (html.match(new RegExp(`<${tag}[ >]`, "g")) ?? []).length;
        const close = (html.match(new RegExp(`</${tag}>`, "g")) ?? []).length;
        expect(open, `${tag} in ${JSON.stringify(input)} => ${JSON.stringify(html)}`).toBe(close);
      }
    }
  });
});
