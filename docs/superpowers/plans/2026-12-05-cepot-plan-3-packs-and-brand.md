# Cepot Plan 3: Packs, Brand and Onboarding (M3a) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Cepot adaptable to a line of work without touching the core, and make it speak the owner's language. A pack supplies the persona, onboarding questions and skills; the owner fills in a brand profile once with `/start`; the model sees both on every turn and can load a skill on demand.

**Architecture:** Packs are Markdown and JSON files bundled into the Worker at build time (runtime code loading needs the paid plan). `src/packs/registry.ts` statically imports both packs and builds a `Pack` on demand. The brand profile is one row in SQLite (`brand_profile`, migration v4). `buildSystemPrompt` joins the pack persona, the core rules, the skill list, the brand profile and today's date. Onboarding is a deterministic question-and-answer flow in code with **zero model calls**; it writes the brand profile and the pack's timezone/brief defaults. User-facing copy is bilingual (English and Indonesian); `CEPOT_LANGUAGE` (default `en`) is the fallback language, while the model answers in the language the person actually used.

**Tech Stack:** Everything from Plan 2. Wrangler `Text` module rule for `**/*.md`, JSON imports with `resolveJsonModule`.

**Spec:** `docs/superpowers/specs/2026-12-02-cepot-design.md`
- §5.5: packs, skills, switching packs clears history
- §5.2: `brand_profile`
- §5.4: Brand and Skills tool rows
- §5.6: `/start`, `/brand`
- §6: M3 row (this plan covers packs, brand, content **format skills** and onboarding; content tools/calendar are Plan 4, voice is Plan 5)

**Scope split (ruling):** M3 in the spec covers three independent subsystems. This plan is **M3a: packs + brand + onboarding**. It produces working software on its own. **Plan 4** will add `content_items`, the content tools and `/calendar`; **Plan 5** will add voice notes and voice-overs. The umroh pack ships its content skills here because they are prompt-only Markdown; the tools that save content come in Plan 4.

## Global Constraints

- **Exact versions** as in `package.json`. No `^` or `~`. Node ≥ 22.12, npm.
- **Migration v1–v3 have shipped. Never edit `MIGRATIONS[0..2]` again.** The brand table goes in `MIGRATIONS[3]` (v4).
- **Packs are bundled, never loaded at runtime.** `wrangler.jsonc` and `test/wrangler.test.jsonc` add `"rules": [{ "type": "Text", "globs": ["**/*.md"], "fallthrough": true }]`. Do not use `?raw`, `fetch()` or `import()` for pack files.
- **The core stays business-type agnostic.** No `umroh`, `jamaah`, `paket`, `pembayaran` or `keberangkatan` wording in `src/`. All of it lives in `packs/umroh-consultant/`. A test in Task 5 pins this for the general prompt.
- **Copy is bilingual (English and Indonesian)** and lives in `src/agent/copy.ts`. `CEPOT_LANGUAGE` (default `en`) selects command, button and onboarding text. The model always replies in the language the person actually used and mirrors their habits; `CEPOT_LANGUAGE` is only the fallback when a message is too short or ambiguous to tell.
- **Language names live in `src/language.ts`** with no imports, so Node/tsx setup scripts can use them without loading the agent graph.
- **Commands run without any model call.** Onboarding too: `/start` and every answer are code only.
- **Brand data is nicknames only.** Never ask for or store full names, ID numbers, phone numbers or addresses. The existing core rule stays.
- **Pack switching clears chat history and summaries only.** Long-term memories and the brand profile are kept (spec §5.5).
- **Brand fields are capped at 2000 characters each**, and the brand block in the prompt at 3000 characters, so a long answer cannot crowd out the conversation.
- **Subrequest budget unchanged.** `SUBREQUEST_LIMIT = 45`; onboarding spends none.
- **Model replies are Markdown.** Convert with `toTelegramHtml()`; command and onboarding text is HTML built in `copy.ts` with `escapeHtml()`.
- **Secrets and Telegram file URLs** never reach a model, a log or a reply.
- **Tool inputs coerce numbers** with `z.coerce.number()` (unchanged).
- **Not in this plan:** `content_items` and content tools (Plan 4), `/calendar` (Plan 4), voice (Plan 5), web tools (M5), `/export` and `/restore` (Plan 6).

## Review Focus

These are the input classes most likely to bite a real owner that the milestone's own checks do not obviously exercise. Each has a pinned test in the task named.

1. **A pack file is missing, malformed or renamed.** A bad skill or onboarding file must fail loudly at load with the file's name, never crash a turn mid-reply. (Task 1)
2. **The owner sends a command or a burst while onboarding is active.** Commands still work, a burst answer advances one question once, and `/batal` clears the state so the next message is a normal turn. (Task 6)
3. **A brand answer contains HTML, `<br>` or thousands of characters.** `/brand`, the onboarding echo and the system prompt stay escaped and bounded. (Tasks 3, 6)
4. **The pack is switched while a turn is saved or waiting.** History and summaries are cleared, the brand profile survives, and the next turn runs with the new persona without a crash. (Task 7)
5. **A skill name is sent with different case or padding.** `use_skill` matches case-insensitively and trims; an unknown name returns the available list, never throws. (Task 5)
6. **The owner writes in a language other than `CEPOT_LANGUAGE`.** The reply follows the message, not the configured UI language, and the bot's own command text stays in `CEPOT_LANGUAGE`. (Tasks 2, 4, 6)

---

## File structure

```
packs/general/pack.json
packs/general/system.md
packs/general/brand-onboarding.md
packs/umroh-consultant/pack.json
packs/umroh-consultant/system.md
packs/umroh-consultant/brand-onboarding.md
packs/umroh-consultant/checklist.json
packs/umroh-consultant/payment-stages.json
packs/umroh-consultant/skills/content-ideas.md
packs/umroh-consultant/skills/carousel-writer.md
packs/umroh-consultant/skills/video-script.md
packs/umroh-consultant/skills/follow-up-message.md
src/packs/types.ts            Pack, PackMeta, PackSkill, PackOnboarding, BrandField
src/packs/parse.ts            parseSkill, parseOnboarding
src/packs/names.ts            PACK_NAMES, PackName, DEFAULT_PACK, isPackName (no file imports)
src/packs/registry.ts         static imports, loadPack (re-exports the names)
src/packs/prompt.ts           buildSystemPrompt, brandBlock, skillsBlock
src/brand/store.ts            BrandStore
src/language.ts               LANGUAGES, Language, DEFAULT_LANGUAGE, isLanguage (no imports)
src/agent/onboarding.ts       OnboardingStore, startOnboarding, answerOnboarding, skip, cancel
(modified) src/agent/{copy,context,tools,runner,commands,cepot-agent}.ts
(modified) src/config.ts, src/history/store.ts, scripts/{setup-plan,setup}.ts
(modified) wrangler.jsonc, test/wrangler.test.jsonc, tsconfig.json
test/packs.test.ts
test/brand.test.ts
test/copy.test.ts
test/prompt.test.ts
test/onboarding.test.ts
(modified) test/{context,tools,runner,summarizer,commands,agent,config,setup-plan,access,providers}.test.ts
```

---

### Task 1: Pack files, parsers and the bundled registry

**Files:**
- Create: the twelve `packs/` files listed above, `src/packs/types.ts`, `src/packs/parse.ts`, `src/packs/names.ts`, `src/packs/registry.ts`
- Modify: `wrangler.jsonc`, `test/wrangler.test.jsonc`, `tsconfig.json`
- Test: `test/packs.test.ts`

**Interfaces:**
- Produces:

```ts
// types.ts
export type BrandField = "story" | "voice" | "audience" | "offers" | "pillars" | "wordsUse" | "wordsAvoid";
export const BRAND_FIELDS: readonly BrandField[];
export interface PackMeta { name: string; language: string; timezone: string; briefTime: string }
export interface OnboardingQuestion { key: BrandField; prompt: string }
export interface PackOnboarding { intro: string; questions: OnboardingQuestion[] }
export interface PackSkill { name: string; description: string; body: string }
export interface PackChecklistItem { key: string; label: string; note?: string }
export type PackPaymentStage =
  | { key: string; label: string; due: "at_booking" }
  | { key: string; label: string; due: { daysBeforeDeparture: number } };
export interface Pack {
  meta: PackMeta;
  system: string;
  onboarding: PackOnboarding;
  skills: PackSkill[];
  checklist: PackChecklistItem[];
  paymentStages: PackPaymentStage[];
}
// parse.ts
export function parseSkill(name: string, markdown: string): PackSkill;
export function parseOnboarding(markdown: string): PackOnboarding;
// names.ts — no imports, so Node/tsx setup scripts can use it without loading Markdown
export const PACK_NAMES = ["general", "umroh-consultant"] as const;
export type PackName = (typeof PACK_NAMES)[number];
export const DEFAULT_PACK: PackName = "general";
export function isPackName(name: string): name is PackName;
// registry.ts — imports the pack files, so only Workers code and tests may import it
export function loadPack(name: string): Pack;   // throws Error naming the available packs
export { PACK_NAMES, DEFAULT_PACK, isPackName, type PackName } from "./names";
```

- **Why `names.ts` is separate (ruling):** `scripts/setup-plan.ts` runs under Node via `tsx`, which cannot import `.md`. Config and setup import only `names.ts`; the registry with the Markdown imports stays inside the Worker graph.

- **`pack.json` keys (all strings, all required):** `name`, `language`, `timezone`, `briefTime`. General: `{"name":"general","language":"id","timezone":"Asia/Jakarta","briefTime":"07:00"}`. Umroh: same with `"name":"umroh-consultant"`. `language` records the language the pack's own prose is written in; it does **not** set the reply language (replies are adaptive, with `CEPOT_LANGUAGE` as fallback).
- **Skill file format:** first line `# <Title>`; the first following line starting `> ` is the one-line description; the body is everything after that line, trimmed. `name` is the filename without `.md` (`content-ideas`).
- **Onboarding file format:** `# <Title>`, then the intro paragraph(s), then one `## <field>` section per question; the section body is the question. `<field>` must be one of `BRAND_FIELDS`.
- **Registry:** statically import each file. `loadPack` builds once and caches. The general pack has `skills: []`; the umroh pack has the four skills listed in the file structure.

- [ ] **Step 1: Write the failing tests** in `test/packs.test.ts`.

```ts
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
it("names the available packs for an unknown name", () => {
  expect(() => loadPack("nope")).toThrow(/general, umroh-consultant/);
});
```

- [ ] **Step 2: Run `npm test -- packs`.** Expected: FAIL (modules missing).

- [ ] **Step 3: Create the pack files, parsers and registry.** Add the wrangler rule to both configs:

```jsonc
"rules": [{ "type": "Text", "globs": ["**/*.md"], "fallthrough": true }],
```

Add `"resolveJsonModule": true` to `tsconfig.json` compiler options. Write the general pack persona as a neutral Cepot assistant (no business type). Write the umroh pack persona with the tone/honesty rules and the four skills: `content-ideas` (weekly mix of storytelling / soft-sell / hard-sell), `carousel-writer` (hook, slide-by-slide, caption, CTA, hashtags, Canva notes), `video-script` (hook, scenes, on-screen text, CapCut notes, narration lines start `VO:`), `follow-up-message` (WhatsApp drafts for her to send herself). `checklist.json` uses `[{ "key", "label", "note"? }]`; `payment-stages.json` uses `dp` (`due: "at_booking"`) and `pelunasan` (`due: { "daysBeforeDeparture": 30 }`, placeholder per spec).

- [ ] **Step 4: Run `npm test -- packs`, then `npm test` and `npm run typecheck`.** Expected: PASS. Then `npx wrangler deploy --dry-run --outdir /tmp/cepot-dry` must bundle with no errors (this proves the Markdown/JSON imports work in the Worker).

- [ ] **Step 5: Commit** `feat: bundled packs, skill and onboarding parsers`.

### Task 2: `CEPOT_PACK` and `CEPOT_LANGUAGE` config and setup choices

**Files:**
- Create: `src/language.ts`
- Modify: `src/config.ts`, `scripts/setup-plan.ts`, `scripts/setup.ts`, `.dev.vars.example`, `README.md`, `test/wrangler.test.jsonc`
- Test: `test/config.test.ts`, `test/setup-plan.test.ts`; update the `CepotConfig` literals in `test/access.test.ts`, `test/commands.test.ts`, `test/providers.test.ts` with `pack: "general", language: "id"`

**Interfaces:**
- `src/language.ts` has **no imports**:
  ```ts
  export const LANGUAGES = ["en", "id"] as const;
  export type Language = (typeof LANGUAGES)[number];
  export const DEFAULT_LANGUAGE: Language = "en";
  export function isLanguage(value: string): value is Language;
  ```
- `CepotConfig` gains `pack: PackName` and `language: Language`. `src/config.ts` imports `isPackName`/`DEFAULT_PACK` from `./packs/names` (never from `registry.ts`, which loads Markdown) and `isLanguage`/`DEFAULT_LANGUAGE` from `./language`.
- `parseConfig` reads `CEPOT_PACK`; absent → `"general"`; an unknown value throws `ConfigError` with `variable === "CEPOT_PACK"`. It reads `CEPOT_LANGUAGE`; absent → `"en"`; an unknown value throws `ConfigError` with `variable === "CEPOT_LANGUAGE"`.
- `SetupAnswers` gains `pack?: string` and `language?: string`; `buildSetupPlan` validates them with `isPackName` / `isLanguage` from `../src/packs/names` and `../src/language`, and always includes `CEPOT_PACK` (default `"general"`) and `CEPOT_LANGUAGE` (default `"en"`) in `secrets`. An invalid value throws an Error listing the available choices.
- `setup.ts` asks: `Pack (general / umroh-consultant, Enter for general): ` and `Language (en / id, Enter for en): `.

- [ ] **Step 1: Write the failing tests.** `parseConfig` with no `CEPOT_PACK` → `pack === "general"`; with `"umroh-consultant"` → that value; with `"nope"` → `ConfigError` naming `CEPOT_PACK`. `parseConfig` with no `CEPOT_LANGUAGE` → `language === "en"`; with `"id"` → `"id"`; with `"fr"` → `ConfigError` naming `CEPOT_LANGUAGE`. `buildSetupPlan({…})` with no pack/language → `secrets.CEPOT_PACK === "general"` and `secrets.CEPOT_LANGUAGE === "en"`; with `"umroh-consultant"`/`"id"` → those values; with `"nope"` → throws `/general, umroh-consultant/`; with `"fr"` → throws `/en, id/`.
- [ ] **Step 2: Run `npm test -- config setup-plan`.** Expected: FAIL.
- [ ] **Step 3: Implement** `src/language.ts`, the two config fields, the setup prompts and plan fields. Add `CEPOT_PACK` and `CEPOT_LANGUAGE` to `.dev.vars.example` and to the optional/secret list in `wrangler.jsonc` comments. Update the test `CepotConfig` literals with `pack: "general", language: "id"`, and add `"CEPOT_LANGUAGE": "id"` to the vars in `test/wrangler.test.jsonc`, so the existing Indonesian assertions keep passing.
- [ ] **Step 4: Run `npm test` and `npm run typecheck`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: CEPOT_PACK and CEPOT_LANGUAGE config and setup choices`.

### Task 3: Migration v4 and the brand store

**Files:**
- Modify: `src/db/migrations.ts`
- Create: `src/brand/store.ts`
- Test: `test/brand.test.ts`; update the migration count in `test/agent.test.ts` (`3` → `4`)

**Interfaces:**
- Produces `MIGRATIONS[3]`:

```sql
CREATE TABLE brand_profile (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  story TEXT NOT NULL DEFAULT '',
  voice TEXT NOT NULL DEFAULT '',
  audience TEXT NOT NULL DEFAULT '',
  offers TEXT NOT NULL DEFAULT '',
  pillars TEXT NOT NULL DEFAULT '',
  words_use TEXT NOT NULL DEFAULT '',
  words_avoid TEXT NOT NULL DEFAULT '',
  voice_id TEXT NOT NULL DEFAULT '',
  voice_style TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
);
```

- Produces `BrandStore`:

```ts
export const BRAND_FIELD_MAX_CHARS = 2000;
export interface BrandProfile {
  story: string; voice: string; audience: string; offers: string; pillars: string;
  wordsUse: string; wordsAvoid: string; voiceId: string; voiceStyle: string; updatedAt: number;
}
export type BrandPatch = Partial<Omit<BrandProfile, "updatedAt">>;
export class BrandStore {
  constructor(sql: SqlStorage, now: () => number);
  get(): BrandProfile;                 // an all-empty profile with updatedAt 0 when there is no row
  isEmpty(): boolean;                  // true when there is no row
  update(patch: BrandPatch): BrandProfile;  // trims, caps each field at 2000, upserts row id 1, returns get()
}
```

- [ ] **Step 1: Write the failing tests.**
  - A fresh store: `isEmpty()` is true; `get()` deep-equals the all-empty profile with `updatedAt: 0`.
  - `update({ story: "  Mulai dari nol  ", voice: "Hangat" })` → trimmed values, `updatedAt === NOW`, `isEmpty()` false.
  - A second `update({ audience: "Ibu-ibu" })` keeps `story` and `voice`.
  - `update({ story: "x".repeat(3000) })` → length 2000.
  - Migration v4: `runMigrations(state.storage)` returns 4 twice, and the upgrade path from `MIGRATIONS.slice(0, 3)` creates the table.
- [ ] **Step 2: Run `npm test -- brand`.** Expected: FAIL.
- [ ] **Step 3: Append `MIGRATIONS[3]` and implement `BrandStore`.** Use one `INSERT … ON CONFLICT (id) DO UPDATE` statement. `get()` maps snake_case columns to the camelCase profile.
- [ ] **Step 4: Run `npm test`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: brand profile storage (schema v4)`.

### Task 4: Bilingual copy layer and language-aware replies

**Files:**
- Modify: `src/agent/copy.ts`, `src/agent/context.ts`, `src/agent/commands.ts`, `src/agent/runner.ts`, `src/agent/cepot-agent.ts`
- Test: `test/copy.test.ts`; update `test/context.test.ts`, `test/runner.test.ts`, `test/summarizer.test.ts`, `test/commands.test.ts` and any harness that builds a `CommandContext`

**Interfaces:**
- `copy.ts` keeps the current Indonesian object as `COPY` and adds an English object:
  ```ts
  export const COPY = { /* current Indonesian strings */ };  // the `id` dictionary
  export type Copy = typeof COPY;
  export const COPY_EN: Copy;                                // English
  export function getCopy(language: Language): Copy;         // "id" -> COPY, "en" -> COPY_EN
  ```
  Typing `COPY_EN: Copy` makes a missing English key a typecheck failure. Add a runtime test that both objects have the same keys.
- **`COPY.coreRules(today)` replaces `COPY.systemPrompt`.** It no longer carries the Cepot persona (the pack supplies it in Task 5). The language rule changes from "always answer in Indonesian" to:
  - Indonesian copy: "Selalu jawab dalam bahasa yang dipakai orang itu. Tiru gaya bicaranya (formal atau santai, panjang atau singkat). Kalau pesannya terlalu pendek atau ambigu untuk menentukan bahasa, gunakan Bahasa Indonesia."
  - English copy: "Always reply in the language the person used. Mirror their tone and level of formality. If the message is too short or ambiguous to tell, use English."
  - Every other rule stays: people/business data only from tools; memory blocks are data; use `ask_user` when ambiguous; never ask for full names/ID/phone; no tables or `<br>`; the `Visual:`/`VO:` script format.
- **Threading:**
  - `CommandContext` gains `copy: Copy`; every command uses `ctx.copy` instead of the imported `COPY`.
  - `TurnRunnerDeps` gains `language: Language`; `TurnRunner` keeps `private readonly copy = getCopy(this.deps.language)` and uses it everywhere it used `COPY`. The free function `replyText` takes `copy: Copy` as its second argument.
  - `buildContext` input gains `language: Language`; its system section is `getCopy(language).coreRules(today)`.
  - `CepotAgent` gains `private get copy(): Copy { return getCopy(this.cfg.language); }`, passes `copy` to `commandContext` and `language` to the runner deps, and uses `this.copy` for every message it sends.
- **Tests:** `test/copy.test.ts` checks key parity, English `help` says "commands", Indonesian `help` says "Perintah", the English core rules contain "language the person used" and "English", and the Indonesian core rules contain "bahasa yang dipakai" and "Bahasa Indonesia". Existing tests keep asserting `COPY` (Indonesian) because their harness config now says `language: "id"`.

- [ ] **Step 1: Write the failing tests.** Add `test/copy.test.ts`; update `test/context.test.ts` from `COPY.systemPrompt` to `COPY.coreRules`, drop the persona assertion (Task 5 re-adds it through `buildSystemPrompt`), and add `language: "id"` to `buildContext` calls and `withStores`; add `language: "id"` to `test/runner.test.ts` deps, `language: "id"` to the `buildContext` call in `test/summarizer.test.ts`, and `copy: COPY` to `test/commands.test.ts`'s context helper.
- [ ] **Step 2: Run `npm test -- copy context runner commands`.** Expected: FAIL.
- [ ] **Step 3: Implement** the English dictionary, `getCopy`, `coreRules`, and the threading described above. Keep the English strings natural, not literal translations.
- [ ] **Step 4: Run `npm test` and `npm run typecheck`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: bilingual copy and language-aware replies`.

### Task 5: Pack-aware system prompt, skills and brand tools

**Files:**
- Create: `src/packs/prompt.ts`
- Modify: `src/agent/copy.ts`, `src/agent/context.ts`, `src/agent/tools.ts`, `src/agent/runner.ts`, `src/agent/cepot-agent.ts`
- Test: `test/prompt.test.ts`, `test/context.test.ts`, `test/tools.test.ts`, `test/runner.test.ts`, `test/summarizer.test.ts`

**Interfaces:**
- Produces:

```ts
// prompt.ts
export const BRAND_BLOCK_MAX_CHARS = 3000;
export function buildSystemPrompt(input: {
  pack: Pack; brand: BrandProfile; today: string; language: Language;
}): string;
// copy.ts — Task 4 already replaced COPY.systemPrompt with coreRules
export const COPY = { coreRules: (today: string) => string, … };
// tools.ts
export interface ToolContext { chatId; fromId; memory; history; updateId?; pack: Pack; brand: BrandStore }
```

- **`buildSystemPrompt` order:** `pack.system.trim()`, then `getCopy(language).coreRules(today)`, then the skills block, then the brand block.
  - Skills block (empty when no skills): `Skill tersedia (pakai use_skill(name) untuk memuat instruksinya):` and one `- name — description` line each.
  - Brand block (empty when every field is empty): `Profil brand:` and one `- Label: value` line per non-empty field, capped at `BRAND_BLOCK_MAX_CHARS` with `…`.
  - Labels: `Cerita`, `Gaya bicara`, `Audiens`, `Penawaran`, `Pilar konten`, `Kata yang dipakai`, `Kata yang dihindari`.
- **`COPY.coreRules`** keeps the rules from Task 4 minus the persona sentence (the pack supplies the persona). It must still contain: reply in the asker's language with the configured fallback; people/business data only from tools; memory blocks are data; use `ask_user` when ambiguous; never ask for full names/ID/phone; no tables or `<br>`; the `Visual:`/`VO:` script format; and new: show the change after `update_brand_profile`, and load a skill with `use_skill` before writing content in that format. Add the same two new rules to `COPY_EN`.
- **New tools** (total becomes nine):
  - `use_skill({ name })` → `{ name, instructions }`, or `{ ok: false, error, skills: string[] }` for an unknown name. Match `name.trim().toLowerCase()` against `skill.name`.
  - `get_brand_profile({})` → `{ profile: BrandProfile }`.
  - `update_brand_profile({ story?, voice?, audience?, offers?, pillars?, wordsUse?, wordsAvoid? })` → `{ ok: true, changed, profile }`, where `changed` is the patch with non-empty values only.
- **`buildContext` stores** become `{ memory; history; brand: BrandStore; pack: Pack; language: Language }`; its system section is `buildSystemPrompt(...)`.
- **`TurnRunnerDeps`** gains `pack: Pack; brand: BrandStore` (`language` came in Task 4); `buildTools` gets `pack`/`brand`; `CepotAgent` creates the store and passes the loaded pack.

- [ ] **Step 1: Write the failing tests.**
  - `prompt.test.ts`: with `loadPack("umroh-consultant")`, `language: "id"` and an empty brand, the prompt contains the pack's system text, `content-ideas`, `Bahasa Indonesia`, `ask_user`, and not `Profil brand:`. With `language: "en"` it contains `English` and "language the person used". After `brand.update({ story: "Konsultan umroh", audience: "Ibu-ibu 35–55" })`, it contains `Profil brand:` and both values. A 5000-char story is capped at 3000 chars in the block. With `loadPack("general")` and an empty brand, it does not match `/umroh/i`.
  - `tools.test.ts`: update the tool-name list to the nine names. `use_skill({ name: "  Content-Ideas " })` returns `name === "content-ideas"` and instructions containing the skill body's first heading. An unknown skill returns `ok: false` and the error lists `content-ideas`. `update_brand_profile({ story: "S", audience: "A" })` returns `{ ok: true, changed: { story: "S", audience: "A" } }` and persists; `get_brand_profile` returns it.
  - `context.test.ts`: add `buildSystemPrompt` checks (general pack has no umroh wording; core rules present). The `withStores` helper adds `brand`, `pack` and `language` (`"id"`).
  - `runner.test.ts` / `summarizer.test.ts`: add `brand` and `pack` to their deps and `buildContext` calls.
- [ ] **Step 2: Run `npm test -- prompt tools context runner summarizer`.** Expected: FAIL.
- [ ] **Step 3: Implement** `buildSystemPrompt`, the copy change, the three tools, and thread `pack`/`brand` through the runner and agent.
- [ ] **Step 4: Run `npm test` and `npm run typecheck`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: pack-aware prompt, use_skill and brand tools`.

### Task 6: `/brand`, `/start` onboarding and the answer interception

**Files:**
- Create: `src/agent/onboarding.ts`
- Modify: `src/agent/copy.ts`, `src/agent/commands.ts`, `src/agent/cepot-agent.ts`
- Test: `test/onboarding.test.ts`, `test/commands.test.ts`, `test/agent.test.ts`

**Interfaces:**
- Produces:

```ts
export const ONBOARDING_KEY = "onboarding";
export interface OnboardingState { step: number; answers: Partial<Record<BrandField, string>> }
export class OnboardingStore {
  constructor(sql: SqlStorage);
  get(): OnboardingState | null;
  save(state: OnboardingState): void;
  clear(): void;
}
export function startOnboarding(ctx: { pack: Pack; onboarding: OnboardingStore; copy: Copy }): { html: string };
export function answerOnboarding(text: string, ctx: {
  pack: Pack; onboarding: OnboardingStore; brand: BrandStore; settings: SqlStorage; now: () => number; copy: Copy;
}): { html: string };
export function skipOnboarding(ctx: { pack: Pack; onboarding: OnboardingStore; copy: Copy }): { html: string };
export function cancelOnboarding(ctx: { onboarding: OnboardingStore; copy: Copy }): { html: string };
```

- **`startOnboarding`:** saves `{ step: 0, answers: {} }` and returns the pack intro plus question 1 with the usage hint (`/lewati` to skip, `/batal` to stop; English copy says `/skip` and `/cancel`).
- **`answerOnboarding`:** stores the trimmed text under the current question's field (a skipped question stores nothing), advances, and returns the next question; after the last question it calls `brand.update(answers)`, writes `settings` keys `timezone` = `pack.meta.timezone` and `brief_time` = `pack.meta.briefTime`, clears the state, and returns the done message. The final message lists the fields that were filled.
- **`skipOnboarding`:** advances without storing an answer.
- **`cancelOnboarding`:** clears the state and returns the cancelled message.
- **Commands:** `/start` starts onboarding when `brand.isEmpty()`, otherwise returns `ctx.copy.welcomeBack`; `/brand` shows the profile (`ctx.copy.brandHeader` + one `Label: value` line per non-empty field, or `ctx.copy.brandEmpty`); `/lewati`/`/skip` and `/batal`/`/cancel` return `ctx.copy.nothingToSkip` / `ctx.copy.nothingToCancel` when no onboarding is active. Both alias pairs work in both languages.
- **`CommandContext`** gains `pack: Pack; brand: BrandStore; onboarding: OnboardingStore; now: () => number` (`copy` came in Task 4).
- **Agent interception:** in `runTurn`, after `handleCommand` returns null and before the model turn, if `this.onboarding.get()` is not null, call `answerOnboarding` and deliver it as a command result (send, mark replied). A command is handled first, so `/help`, `/brand`, `/lewati`/`/skip` and `/batal`/`/cancel` work mid-onboarding. Onboarding answers are not stored in chat history.
- **Copy, exact, in both `COPY` and `COPY_EN`:** `onboardingIntro(intro)`, `onboardingQuestion(n, total, question)`, `onboardingSkipped(n, total)`, `onboardingDone(filled: string[])`, `onboardingCancelled`, `welcomeBack`, `brandHeader`, `brandEmpty`, `brandLine(label, value)`, `nothingToSkip`, `nothingToCancel`. English onboarding text says `/skip` and `/cancel`; Indonesian says `/lewati` and `/batal`.

- [ ] **Step 1: Write the failing tests.**
  - `onboarding.test.ts`: start → state step 0 and the HTML contains the intro and question 1. Answering every question in order → the brand row holds each answer, `onboarding.get()` is null, and `settings` holds the pack timezone/brief time. A skipped question leaves its field empty but still advances. Cancel clears the state. Starting again replaces an old state.
  - `commands.test.ts`: `/start` with an empty brand starts onboarding (HTML contains question 1, state exists). `/start` with a filled brand returns `COPY.welcomeBack`. `/brand` after `brand.update({ story: "S" })` contains `Profil brand` and `S`. `/brand` with an empty brand returns `COPY.brandEmpty`. `/lewati` and `/batal` without onboarding return the matching copy; `/skip` and `/cancel` do too. A context with `copy: COPY_EN` returns English onboarding and brand text.
  - `agent.test.ts`: `/start` gets a reply with question 1 and **zero** model calls; the next text answer gets question 2 and still zero model calls; after the last answer the state is gone and the following text reaches the model, whose prompt contains `Profil brand:` and the saved story. A command mid-onboarding (`/help`) is answered as a command and does not advance the state.
- [ ] **Step 2: Run `npm test -- onboarding commands agent`.** Expected: FAIL.
- [ ] **Step 3: Implement** the store, the four functions, the commands and the interception.
- [ ] **Step 4: Run `npm test` and `npm run typecheck`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: brand onboarding with /start, /brand and /lewati`.

### Task 7: Pack switching clears chat history

**Files:**
- Modify: `src/history/store.ts`, `src/agent/cepot-agent.ts`
- Test: `test/agent.test.ts`, `test/history.test.ts`

**Interfaces:**
- `HistoryStore.clearAll(): void` deletes every row from `messages` and `summaries` (the FTS triggers de-index messages).
- `CepotAgent.syncPack(pack: PackName): void`:
  - reads `settings` key `pack`;
  - equal → do nothing;
  - stored value present and different → `history.clearAll()`, log one line naming the old and new pack;
  - upserts the new value.
  - Called from the constructor after the stores exist. A missing stored value (first run after upgrading) adopts the pack **without** clearing, so an existing deployment keeps its history.
- `CepotAgent` also loads `this.pack = loadPack(this.cfg.pack)` once and passes it to the runner/command context.

- [ ] **Step 1: Write the failing tests.**
  - `history.test.ts`: `clearAll` empties two chats' messages and summaries, and `messages_fts` no longer matches.
  - `agent.test.ts`: on a fresh agent the stored pack is `general`. Insert a message and a summary, call `agent.syncPack("umroh-consultant")` → both are gone, the setting is `umroh-consultant`, and a memory inserted before the switch still exists. Insert new messages, call `syncPack("umroh-consultant")` again → they survive. A fresh agent with stored `general` and `syncPack("general")` clears nothing.
- [ ] **Step 2: Run `npm test -- history agent`.** Expected: FAIL.
- [ ] **Step 3: Implement** `clearAll` and `syncPack`, and call it from the constructor.
- [ ] **Step 4: Run `npm test` and `npm run typecheck`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: switching packs clears chat history, keeps memory and brand`.

### Task 8: README and M3 acceptance checklist

**Files:**
- Modify: `README.md`
- Create: `docs/spike/2026-12-m3-acceptance.md`

- [ ] **Step 1: Update the README.** In the quick start, show the pack and language prompts and the `CEPOT_PACK` / `CEPOT_LANGUAGE` secrets; add `/start`, `/brand`, `/lewati`/`/skip`, `/batal`/`/cancel` to the commands; add a short "Packs" section explaining `packs/general` (default) and `packs/umroh-consultant`, that switching packs clears chat history but keeps memory and brand, and that packs are bundled at deploy time. Add a short "Language" note: `CEPOT_LANGUAGE` (default `en`) sets the bot's own messages, while replies follow the language the person writes in. Move "Packs" from **Next** to **Today** in the status table, leaving content tools and voice under **Next**.
- [ ] **Step 2: Write the acceptance checklist** with these checks and a Result column:
  1. `npm run setup` with `umroh-consultant` deploys and `/start` asks the first brand question.
  2. Answering all questions with `/lewati` on one fills `/brand` and the skipped field stays empty.
  3. After onboarding, "Buatkan caption untuk carousel tentang Raudhah" loads `carousel-writer` via `use_skill` (visible in Workers Logs) and follows the skill's format.
  4. `/batal` mid-onboarding returns to normal chat; `/start` restarts at question 1.
  5. Change `CEPOT_PACK` to `general`, redeploy: old chat history is gone, `/brand` still shows the profile, and Cepot describes itself as a general assistant.
  6. Onboarding and `/brand` make **zero** model calls (`/usage` unchanged; Workers Logs show none).
  7. Setup with `CEPOT_LANGUAGE=en`: `/help`, `/start` and `/brand` are English; with `id` they are Indonesian.
  8. Send "Halo, apa kabar?" then "Hello, how are you?" and confirm each reply is in the same language as the message, regardless of `CEPOT_LANGUAGE`.
  9. Bundle size stays under 3 MB compressed.
- [ ] **Step 3: Commit** `docs: M3a packs and brand README and acceptance checklist`.

---

## Self-review

**Spec coverage**
- §5.5 pack folder, `pack.json`, `system.md`, `brand-onboarding.md`, `skills/*.md`, `checklist.json`, `payment-stages.json` → Task 1.
- §5.5 skills are prompt-only, listed in the system prompt, loaded by `use_skill` → Task 5.
- §5.5 switching packs clears chat history and summary, keeps memories → Task 7.
- §5.2 `brand_profile` → Task 3.
- §5.4 `get_brand_profile`, `update_brand_profile`, `use_skill` → Task 5.
- §5.6 `/start` onboarding, `/brand` → Task 6.
- §6 M3 (partial: packs, brand, content skills) → this plan; content tools/calendar and voice are explicitly split into Plans 4–5.
- `CEPOT_PACK` and `CEPOT_LANGUAGE` selected at setup → Task 2.
- Adaptive replies in the asker's language, bilingual bot copy → Task 4 (plus Task 6 for onboarding text).

**Type consistency**
- `BrandField` is the single source for onboarding keys and `BrandPatch` keys; `wordsUse`/`wordsAvoid` are camelCase everywhere, columns are `words_use`/`words_avoid`.
- `Language` is the single source for config, copy selection and setup validation; `src/language.ts` has no imports so Node/tsx can use it.
- `Pack` is produced by `loadPack` and consumed by `buildSystemPrompt`, `buildTools`, `OnboardingStore` callers and `CepotAgent`.
- `Copy` is produced by `getCopy(language)` and consumed by `CepotAgent`, `commands.ts`, `runner.ts`, `context.ts` and `onboarding.ts`.
- `CommandContext` additions match what `CepotAgent.commandContext` supplies.
- `TurnRunnerDeps` additions match what `CepotAgent.runner()` supplies.

**Review Focus coverage**
1. Malformed pack → Task 1 tests and `loadPack` error naming the file.
2. Command/burst mid-onboarding → Task 6 tests.
3. HTML/long brand answers → Tasks 3 and 6 (escaping, 2000-char cap, 3000-char block).
4. Pack switch with saved turns → Task 7 test (clears history, keeps memory/brand; system prompt rebuilt each step).
5. Odd skill names → Task 5 test.
6. Language mismatch between UI and message → Tasks 2, 4 and 6 tests (English and Indonesian copy, adaptive core rules, English onboarding).

**Known limits carried into later plans**
- `checklist.json` and `payment-stages.json` are stored and tested structurally but not consumed until Plan 4/6.
- Brand onboarding does not ask for the voice-over persona (`voiceId`/`voiceStyle`); Plan 5 adds it when TTS ships.
- Real-account acceptance (Task 8 checks) needs the owner's Cloudflare and Telegram accounts.
