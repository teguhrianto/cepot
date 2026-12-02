// Builds the blind-rating page from bakeoff/out/*/writing-*.md.
// Model names are replaced by letters; the letter → model key is written to bakeoff/out/blind-key.json
// (git-ignored) and never into the page. Usage: npx tsx bakeoff/make-rating-page.ts <output.html>
import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { WRITING_PROMPTS } from "./fixtures";

const OUT = join(import.meta.dirname, "out");
const TEMPLATE = join(import.meta.dirname, "rating-page.template.html");
const KEY_FILE = join(OUT, "blind-key.json");

const TASK_TITLES: Record<string, string> = {
  "carousel-storytelling": "Carousel storytelling · momen pertama melihat Ka'bah",
  "video-softsell": "Naskah video soft-selling · persiapan dokumen",
  "weekly-ideas": "10 ide konten minggu ini",
};

function shuffle<T>(items: T[]): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

/** The model's answer only: between the first "---" after the header and the rating footer. */
function answerOf(file: string): string | null {
  if (/^ERROR:/m.test(file)) return null;
  const start = file.indexOf("\n---\n");
  const end = file.lastIndexOf("\n---\n**Rating");
  if (start < 0 || end <= start) return null;
  return file.slice(start + 5, end).trim();
}

async function main() {
  const outPath = process.argv[2];
  if (!outPath) throw new Error("usage: make-rating-page.ts <output.html>");

  const modelDirs = (await readdir(OUT, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
  // Reuse an existing key so letters stay stable when later models are added.
  const key: Record<string, string> = existsSync(KEY_FILE) ? JSON.parse(await readFile(KEY_FILE, "utf8")) : {};
  const used = new Set(Object.keys(key));
  const letters = "ABCDEFGHIJKLMNOP".split("").filter((l) => !used.has(l));
  for (const dir of shuffle(modelDirs)) {
    if (!Object.values(key).includes(dir)) key[letters.shift()!] = dir;
  }
  const letterOf = Object.fromEntries(Object.entries(key).map(([l, d]) => [d, l]));

  const tasks = [];
  for (const task of WRITING_PROMPTS) {
    const samples = [];
    for (const dir of modelDirs) {
      const file = join(OUT, dir, `writing-${task.id}.md`);
      if (!existsSync(file)) continue;
      const text = answerOf(await readFile(file, "utf8"));
      if (!text) continue;
      const label = letterOf[dir]!;
      samples.push({ id: `${task.id}__${label}`, label, text });
    }
    tasks.push({ id: task.id, title: TASK_TITLES[task.id] ?? task.id, prompt: task.prompt, samples: shuffle(samples) });
  }

  const data = JSON.stringify({ tasks }).replace(/</g, "\\u003c");
  const html = (await readFile(TEMPLATE, "utf8")).replace("__DATA__", data);
  await writeFile(outPath, html);
  await writeFile(KEY_FILE, JSON.stringify(key, null, 2));
  const count = tasks.reduce((n, t) => n + t.samples.length, 0);
  console.log(`${count} samples from ${Object.keys(letterOf).length} models → ${outPath}\nkey (private): ${KEY_FILE}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
