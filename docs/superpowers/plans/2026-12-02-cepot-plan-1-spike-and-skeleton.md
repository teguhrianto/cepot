# Cepot Plan 1: Spike (M0) and Skeleton (M1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Measure the free-plan limits and choose default models (M0). Then ship a deployed skeleton where an allowlisted Telegram user gets a reply through webhook → Durable Object → queue, with duplicate updates skipped and strangers ignored (M1).

**Architecture:**
- A single Worker verifies the Telegram webhook (secret header and secret path), filters senders by allowlist, and forwards the parsed update over RPC to one `CepotAgent` Durable Object named `"main"`, built on the Cloudflare Agents SDK.
- The agent records `update_id` in its SQLite store to skip duplicates, queues the turn with `this.queue()`, and the Worker returns 200 at once.
- The queued turn replies through a small Telegram client.
- In M1 the reply is an echo. Plan 2 swaps in the model router.

**Tech Stack:**
- TypeScript, Cloudflare Workers + SQLite-backed Durable Objects
- `agents` (Cloudflare Agents SDK)
- Vitest with `@cloudflare/vitest-plugin`
- `tsx` for scripts
- Spike only: Vercel AI SDK `ai` with `@openrouter/ai-sdk-provider` and `workers-ai-provider`

**Spec:** `docs/superpowers/specs/2026-12-02-cepot-design.md` (sections 3, 5.1, 5.2, 5.6, 5.9, 5.12 and 6 rows M0/M1).

**Roadmap of plans.** Each plan is written after the previous one is done, so it can use what that milestone taught us.

| Plan | Milestone |
|---|---|
| 1 (this) | M0 spike + M1 skeleton |
| 2 | M2 conversation: model router, providers, history, summary, memory, core commands |
| 3 | M3 packs, brand, content |
| 4 | M4 bookings, reminders, morning brief |
| 5 | M5 web research |
| 6 | M6 hardening + v0.1 release |
| 7 | M7 iCalendar feed |
| 8 | M8 landing page |

## Global Constraints

- **Exact versions, no `^` or `~`:**
  - `agents@0.34.1`
  - `wrangler@4.170.0`
  - `vitest@5.1.2`
  - `@cloudflare/vitest-plugin@1.10.2`
  - `typescript@7.0.2`
  - `tsx@4.23.15`
  - Spike only: `ai@7.0.187`, `@openrouter/ai-sdk-provider@3.1.0`, `workers-ai-provider@4.0.1`, `zod@4.6.7`
- **Workers config:** `compatibility_date` = `"2026-12-01"`, `compatibility_flags` = `["nodejs_compat"]`.
- **Free plan only.** Use only bindings available on Workers Free. M1 uses exactly one: the SQLite Durable Object `CEPOT` (class `CepotAgent`, migration `new_sqlite_classes`).
- **Stable SDK APIs only:**
  - Allowed: `Agent`, `this.sql`, `this.queue`, `this.schedule`, `this.scheduleEvery`, `onStart`, `getAgentByName`.
  - Not allowed: Think, Sessions, Channels, Tasks, `AIChatAgent`, `@callable` decorators.
- **Webhook route** is `POST /telegram/<WEBHOOK_PATH_SECRET>`. Every other path returns 404.
- **Who gets a reply:** messages from users not on the allowlist, and every group, supergroup or channel chat, get `200` with no reply and no stored row.
- **The webhook returns immediately.** All Telegram replies happen inside the queued callback, never in the webhook request.
- **Secrets** (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `WEBHOOK_PATH_SECRET`) never appear in logs, replies or error messages.
- **Telegram replies** use `parse_mode: "HTML"` with escaped text. Messages are split at 4,096 characters. If Telegram returns 400 "can't parse entities", resend as plain text.
- **Language.** User-facing copy is Bahasa Indonesia; code, comments and docs are English.
- **Roles in M1.** The owner and helper IDs come from secrets. The spec's `users` table, the `/users` command and the owner-only commands arrive in a later plan. This keeps the role split now, without the storage.
- **Licence.** MIT for this repo. Code copied from talorys or veeclaw gets its notice in `THIRD_PARTY_NOTICES.md` (no copying happens in this plan).

## Review Focus

These are the inputs most likely to hurt a real user that the milestone tests don't obviously exercise. Each now has a test in the task named.

1. **Telegram sends something that isn't a new text message:** an edited message, a photo or sticker, a channel post, a `callback_query`, or an update type we've never seen. Expected: no crash and no 500 (which would make Telegram retry). Allowed users sending a photo get the polite "belum bisa" reply; the rest are ignored. *Tests in Task 3 and Task 6.*
2. **A message with `<`, `>` or `&`, or one longer than 4,096 characters.** Expected: it is escaped, and split into several messages without breaking a word or HTML tag. *Tests in Task 4.*
3. **The same update processed twice**, because Telegram retried or the queue retried after a send. Expected: exactly one reply. *Tests in Task 6.*
4. **A body that isn't JSON, or is JSON without `update_id`.** Expected: `200` and ignored, so no retry storm. *Tests in Task 5.*
5. **`OWNER_TELEGRAM_ID` missing or not a number** after a bad deploy. Expected: the system fails closed. The webhook answers `500`, logs a config error naming the variable but not its value, and nobody gets through. *Tests in Task 2 and Task 5.*

---

## Part A — M0 spike (throwaway)

Spike code lives in `spike/`. It has no tests and is never imported by `src/`. Only the results document matters afterwards.

### Task A1: Limits spike on a Free account

**Files:**
- Create: `spike/limits/package.json`, `spike/limits/wrangler.jsonc`, `spike/limits/src/index.ts`

- [ ] **Step 1: Write a throwaway agent with three probes.** `SpikeAgent extends Agent`, bound as `SPIKE`, with migration `new_sqlite_classes`, the `ai` Workers AI binding, and secret `OPENROUTER_API_KEY`. The Worker routes `GET /probe/:name` to `getAgentByName(env.SPIKE, "main")`, which `this.queue()`s the probe and returns 200.
  - **`loop`:** runs `generateText` with a dummy `get_time` tool and `stopWhen: stepCountIs(6)`. The query parameter `provider=openrouter|workers-ai` picks the model. Use any `:free` OpenRouter model that supports tools, and any Workers AI model with function calling.
  - **`context`:** builds a ~30,000-token prompt string (repeat a 1 KB Indonesian paragraph), plus 200 fake message rows inserted and read back through `this.sql`. Then it makes one model call.
  - **`subrequests`:** does `fetch("https://example.com/?i=" + i)` for i = 1…60 in sequence and logs the first index that throws, along with the error message.
- [ ] **Step 2: Deploy to a Free-plan account.** Run `npx wrangler@4.170.0 deploy` from `spike/limits`. Expected: a `*.workers.dev` URL is printed.
- [ ] **Step 3: Run each probe 3 times** with `curl https://<url>/probe/loop?provider=openrouter`, then `provider=workers-ai`, then `/probe/context`, then `/probe/subrequests`.
- [ ] **Step 4: Record the measurements.** For each run, note CPU time and wall time per invocation from the dashboard (Workers → cepot-spike → Observability/Logs), and the subrequest failure index. Also note: did any invocation fail with a CPU-limit error ("exceeded CPU", error 1102)?
- [ ] **Step 5: Record the account findings.** On a brand-new Cloudflare account, does deploying a Worker plus a SQLite Durable Object ask for a payment method? Answer yes or no, with a screenshot path.

### Task A2: Model bake-off

**Files:**
- Create: `spike/bakeoff/package.json`, `spike/bakeoff/bakeoff.ts`, `spike/bakeoff/fixtures.ts`, `spike/bakeoff/out/` (git-ignored)

- [ ] **Step 1: Write `fixtures.ts`.**
  - **A made-up brand profile:** an umroh consultant brand "Teh Rina Umroh" with voice notes, a package list and three content pillars. Never use the first user's real brand or customer data.
  - **3 writing prompts in Indonesian:**
    1. A storytelling carousel about first sight of the Kaaba: 7 slides, caption, CTA, hashtags.
    2. A soft-sell 45-second video script about preparing documents.
    3. "10 ide konten minggu ini" mixing storytelling, soft-sell and hard-sell.
  - **20 scripted tool turns** (the number the spec's M0 row asks for) against fake tools `add_booking`, `list_bookings`, `set_checklist_item`, `record_payment`, `schedule_content`, `remember`, each with a zod schema. Each turn gives an Indonesian user message plus the expected tool name and key arguments. Example: *"Kel. Bu A 3 orang berangkat 14 Feb, DP 15 jt"* expects `add_booking` with `travellers: 3`, `departureDate: "2027-02-14"`, `dp: 15000000`.
- [ ] **Step 2: Write `bakeoff.ts`.**
  - **Candidates:** fetch `https://openrouter.ai/api/v1/models`, keep IDs ending in `:free` whose `supported_parameters` include `tools`, and pick the 4 with the largest `context_length`. Add 1 Workers AI model that supports function calling, called through Cloudflare's OpenAI-compatible endpoint (`/accounts/{id}/ai/v1`) with an API token.
  - **For each model:**
    - Run the 3 writing prompts and write the output to `out/<model>/writing.md`.
    - Run the 20 tool turns. Score each turn PASS when the expected tool is called and its arguments pass the zod schema plus the key-argument check. Write the results to `out/<model>/tools.json`.
  - **Pacing:**
    - Wait 3.5 s between OpenRouter calls (20 per minute).
    - Stop at 45 OpenRouter calls per UTC day. 4 models × 23 calls = 92, so expect the run to take 2–3 days.
    - `--resume` skips outputs that already exist, so the run can continue the next day.
- [ ] **Step 3: Run it.** `npx tsx bakeoff.ts` (and `--resume` on the following day if needed). Expected: every candidate has `writing.md` and `tools.json`.
- [ ] **Step 4: Rate the writing.** The consultant rates each `writing.md` from 1 to 5 on "sounds natural in Indonesian" and "would I post this". Record her ratings.

### Task A3: Results and decisions

**Files:**
- Create: `docs/spike/2026-12-m0-results.md`
- Modify: `.gitignore` (add `spike/**/out/`, `spike/**/node_modules/`)

- [ ] **Step 1: Write the results.**
  - CPU and wall time per probe.
  - Whether the 50-subrequest cap applies inside a Durable Object queue callback.
  - Whether a payment method is needed.
  - The bake-off table: model, tool-turn pass rate out of 20, her two ratings.
- [ ] **Step 2: Write the decisions.**
  - **Default model lists** for the roles `chat`, `writing` and `background` (background defaults to Workers AI).
  - **Turn-splitting rule for Plan 2.** If the `loop` probe exceeded the CPU or subrequest limit, each model step runs as its own queue item. Otherwise a turn may run up to 6 steps in one invocation.
  - **Whether the README may say "no credit card needed".**
- [ ] **Step 3: Commit.**

```bash
git add spike docs/spike .gitignore
git commit -m "spike: measure free-plan limits and compare free models (M0)"
```

---

## Part B — M1 skeleton

### File structure

```
package.json  tsconfig.json  wrangler.jsonc  vitest.config.ts  .gitignore  .dev.vars.example
LICENSE  THIRD_PARTY_NOTICES.md  README.md  .github/workflows/ci.yml
src/index.ts                  Worker entry: routing, secret check, access check, forward to agent
src/config.ts                 parseConfig(env) → CepotConfig, ConfigError
src/security/timing-safe.ts   timingSafeEqual
src/security/access.ts        checkAccess
src/telegram/types.ts         subset of Bot API types we read
src/telegram/parse.ts         parseUpdate
src/telegram/format.ts        escapeHtml, splitMessage
src/telegram/client.ts        createTelegramClient, TelegramApiError
src/agent/copy.ts             Indonesian user-facing strings
src/agent/deps.ts             AgentDeps, createDeps
src/agent/cepot-agent.ts      CepotAgent (Durable Object)
src/db/migrations.ts          MIGRATIONS, runMigrations
scripts/setup-plan.ts         buildSetupPlan (pure, tested)
scripts/setup.ts              interactive setup (I/O wrapper)
test/wrangler.test.jsonc      test config with test vars
test/setup.ts                 warm-up (SDK example pattern)
test/*.test.ts
```

### Task 1: Project scaffold

**Files:**
- Create: `package.json`, `tsconfig.json`, `wrangler.jsonc`, `vitest.config.ts`, `test/wrangler.test.jsonc`, `test/setup.ts`, `.gitignore`, `.dev.vars.example`, `LICENSE` (MIT, "Copyright (c) 2026 Cepot contributors"), `THIRD_PARTY_NOTICES.md` (heading only), `README.md` (name, tagline from spec §1a, "work in progress"), `.github/workflows/ci.yml`, `src/index.ts` (stub)
- Test: `test/routing.test.ts`

**Interfaces:**
- Produces:
  - npm scripts `test`, `typecheck` (`tsc --noEmit`), `types` (`wrangler types`), `deploy` (`wrangler deploy`), `setup` (`tsx scripts/setup.ts`).
  - Generated `Env` type in `worker-configuration.d.ts`.
  - `wrangler.jsonc`: `name: "cepot"`, `main: "src/index.ts"`, a DO binding `{ name: "CEPOT", class_name: "CepotAgent" }`, a migration `{ tag: "v1", new_sqlite_classes: ["CepotAgent"] }`, `observability.enabled: true`.
  - `test/wrangler.test.jsonc`: the same, plus `vars`:
    - `TELEGRAM_BOT_TOKEN: "123:test"`
    - `TELEGRAM_WEBHOOK_SECRET: "hdr-secret"`
    - `WEBHOOK_PATH_SECRET: "path-secret"`
    - `OWNER_TELEGRAM_ID: "111"`
    - `HELPER_TELEGRAM_IDS: "222"`
    - `TELEGRAM_API_BASE: "http://telegram.invalid"`
  - `vitest.config.ts`: `cloudflareTest({ wrangler: { configPath: "test/wrangler.test.jsonc" } })`, `setupFiles: ["test/setup.ts"]`, `testTimeout: 15000`.
  - CI runs `npm ci`, `npm run typecheck` and `npm test` on push and PR.

- [ ] **Step 1: Write the failing test** `test/routing.test.ts`

```ts
import { exports } from "cloudflare:workers";
import { it, expect } from "vitest";

it("unknown path returns 404", async () => {
  const res = await exports.default.fetch("http://x/");
  expect(res.status).toBe(404);
});
```

- [ ] **Step 2: Run `npm install`, `npm run types`, then `npm test`.** Expected: FAIL, because the stub has no default export or returns something other than 404.
- [ ] **Step 3: Make `src/index.ts`'s default `fetch` return 404 for everything.** Also export an empty `class CepotAgent extends Agent<Env> {}` so the binding resolves.
- [ ] **Step 4: Run `npm test` and `npm run typecheck`.** Expected: PASS, with no type errors.
- [ ] **Step 5: Commit** `chore: scaffold Cepot worker, tests and CI`.

### Task 2: Config parsing (fail closed)

**Files:** Create `src/config.ts`. Test `test/config.test.ts`.

**Interfaces:**
- Produces:

```ts
export interface CepotConfig {
  telegramToken: string;
  webhookSecretToken: string;   // TELEGRAM_WEBHOOK_SECRET
  webhookPathSecret: string;    // WEBHOOK_PATH_SECRET
  ownerId: number;              // OWNER_TELEGRAM_ID
  helperIds: number[];          // HELPER_TELEGRAM_IDS, comma-separated, optional
  telegramApiBase: string;      // TELEGRAM_API_BASE, default "https://api.telegram.org"
}
export class ConfigError extends Error { readonly variable: string }
export function parseConfig(env: Record<string, unknown>): CepotConfig;
```

- [ ] **Step 1: Write failing tests.**
  - Valid env → `ownerId === 111`, `helperIds` deep-equals `[222]`.
  - `HELPER_TELEGRAM_IDS: " 222, 333 ,"` → `[222, 333]`.
  - Missing `HELPER_TELEGRAM_IDS` → `[]`.
  - Missing `OWNER_TELEGRAM_ID` → throws `ConfigError` with `variable === "OWNER_TELEGRAM_ID"`.
  - `OWNER_TELEGRAM_ID: "abc"` → throws `ConfigError`.
  - A helper ID `"12x"` → throws `ConfigError` with `variable === "HELPER_TELEGRAM_IDS"`.
  - The thrown message does not contain the value of `TELEGRAM_BOT_TOKEN`.
  - Missing `TELEGRAM_API_BASE` → `"https://api.telegram.org"`.
- [ ] **Step 2: Run `npm test -- config`.** Expected: FAIL (module not found).
- [ ] **Step 3: Implement `parseConfig`.** IDs must match `/^\d{1,15}$/`. Required strings must be non-empty. The error message names the variable only.
- [ ] **Step 4: Run `npm test -- config`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: parse and validate config, failing closed`.

### Task 3: Parse Telegram updates

**Files:** Create `src/telegram/types.ts` and `src/telegram/parse.ts`. Test `test/parse.test.ts`.

**Interfaces:**
- Produces:

```ts
export type ChatType = "private" | "group" | "supergroup" | "channel";
interface Base { updateId: number; chatId: number; chatType: ChatType; fromId: number; messageId: number }
export type ParsedUpdate =
  | (Base & { kind: "text"; text: string })
  | (Base & { kind: "unsupported" })       // a new message with no text (photo, voice, sticker, document…)
  | { kind: "ignored"; updateId: number }; // edited_message, channel_post, callback_query (until M2), unknown types
export function parseUpdate(body: unknown): ParsedUpdate | null; // null = malformed or no numeric update_id
```

- [ ] **Step 1: Write failing tests**, one fixture each:
  - A private text message → `kind "text"` with all fields.
  - A photo with a caption → `kind "unsupported"`. Captions are not treated as text in v1.
  - `edited_message` → `ignored`.
  - `channel_post` → `ignored`.
  - `callback_query` → `ignored`.
  - `{update_id: 5, my_chat_member: {...}}` → `ignored`.
  - `{}` → `null`.
  - `"str"` → `null`.
  - `{update_id: "5"}` → `null`.
  - A group text message → `kind "text"` with `chatType "group"`. Filtering happens in `checkAccess`, not here.
- [ ] **Step 2: Run `npm test -- parse`.** Expected: FAIL.
- [ ] **Step 3: Implement `parseUpdate`.** Hand-written type guards, no schema library.
- [ ] **Step 4: Run `npm test -- parse`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: parse Telegram updates into a small typed union`.

### Task 4: Telegram formatting and client

**Files:** Create `src/telegram/format.ts` and `src/telegram/client.ts`. Tests `test/format.test.ts` and `test/telegram-client.test.ts`.

**Interfaces:**
- Produces:

```ts
export function escapeHtml(s: string): string;                 // & < > only
export function splitMessage(text: string, max?: number): string[]; // default 4096
export class TelegramApiError extends Error { status: number; description: string; retryAfter?: number }
export interface TelegramClient {
  sendMessage(chatId: number, html: string): Promise<void>;
  sendChatAction(chatId: number, action: "typing"): Promise<void>;
  setWebhook(url: string, secretToken: string): Promise<void>;
}
export function createTelegramClient(token: string, apiBase: string, fetchFn?: typeof fetch): TelegramClient;
```

- [ ] **Step 1: Write failing tests.**
  - `escapeHtml("a<b>&c")` → `"a&lt;b&gt;&amp;c"`.
  - `splitMessage` on a 10,000-character text made of 100-character lines → every chunk is ≤ 4096 characters, chunks joined back with `"\n"` equal the original, and every split falls on a newline.
  - A single 5,000-character word → split hard at 4096.
  - Text with HTML tags (`<i>…</i>`) → no chunk ends inside a tag. Split before `<`.
  - **Client, with a fake `fetchFn` recording calls:**
    - `sendMessage` posts to `${apiBase}/bot${token}/sendMessage` with JSON `{chat_id, text, parse_mode: "HTML"}`.
    - When the fake returns 400 `{"ok":false,"description":"Bad Request: can't parse entities"}`, it retries once without `parse_mode`, with tags stripped and entities unescaped.
    - A 429 with `parameters.retry_after: 3` → throws `TelegramApiError` with `retryAfter === 3`.
    - A 500 → throws `TelegramApiError` with `status === 500`.
    - The thrown error's `message` never contains the token.
    - A long text → several `sendMessage` calls, in order.
- [ ] **Step 2: Run `npm test -- format telegram-client`.** Expected: FAIL.
- [ ] **Step 3: Implement both files.**
  - `splitMessage` prefers `"\n\n"`, then `"\n"`, then a space, then a hard split. It never cuts inside `<…>`.
  - `apiBase` comes from config, so tests and spikes never hit the real Telegram.
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: Telegram client with HTML escaping, splitting and plain-text fallback`.

### Task 5: Access check and Worker entry

**Files:**
- Create: `src/security/timing-safe.ts`, `src/security/access.ts`
- Modify: `src/index.ts`
- Tests: `test/access.test.ts`, `test/routing.test.ts`

**Interfaces:**
- Consumes: `parseConfig`, `ConfigError` (Task 2), `parseUpdate`, `ParsedUpdate` (Task 3). From Task 6: `CepotAgent#receiveUpdate`, which is stubbed in this task as a method returning `"queued"` so the route can be tested first.
- Produces:

```ts
export function timingSafeEqual(a: string, b: string): boolean; // crypto.subtle.timingSafeEqual on UTF-8 bytes; false when lengths differ
export function checkAccess(update: ParsedUpdate, config: CepotConfig): "allow" | "ignore";
// allow ⇔ kind !== "ignored" && chatType === "private" && fromId ∈ {ownerId, ...helperIds}
```

- **Worker behaviour, in order:**
  1. A path other than `POST /telegram/${webhookPathSecret}` → 404.
  2. `parseConfig` throws → `console.error("cepot: config error:", err.variable)` and return 500.
  3. Header `X-Telegram-Bot-Api-Secret-Token` doesn't match `webhookSecretToken` → 401.
  4. The body doesn't parse as JSON, or `parseUpdate` returns null → 200.
  5. `checkAccess` returns `"ignore"` → 200.
  6. Otherwise, `await (await getAgentByName(env.CEPOT, "main")).receiveUpdate(update)` → 200.

  Note: a ConfigError on the path secret itself makes every path 500, which is acceptable because it's a deploy error.

- [ ] **Step 1: Write failing tests.**
  - **`checkAccess`:** owner in private → allow. Helper in private → allow. Stranger 999 → ignore. Owner in a group → ignore. `ignored` kind → ignore. Owner sending `unsupported` in private → allow.
  - **Routing**, using `exports.default.fetch`:
    - `GET /telegram/path-secret` → 404.
    - `POST /telegram/wrong` → 404.
    - The correct path with a wrong header → 401.
    - The correct path and header with body `"not json"` → 200.
    - Body `{}` → 200.
    - A stranger's text → 200, and `runInDurableObject(stub, a => a.sql\`SELECT COUNT(*) AS n FROM processed_updates\`)` is 0. The table is created in Task 6; until then assert only the status.
    - The owner's text → 200.
- [ ] **Step 2: Run `npm test -- access routing`.** Expected: FAIL.
- [ ] **Step 3: Implement the access check and the Worker entry**, in the order listed above.
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: webhook route with secret, allowlist and fail-closed config`.

### Task 6: CepotAgent with duplicate skipping and queued echo turn

**Files:**
- Create: `src/db/migrations.ts`, `src/agent/copy.ts`, `src/agent/deps.ts`
- Modify: `src/agent/cepot-agent.ts` (move the class here and re-export from `src/index.ts`)
- Test: `test/agent.test.ts`

**Interfaces:**
- Consumes: `ParsedUpdate` (Task 3), `TelegramClient`, `createTelegramClient`, `escapeHtml` (Task 4), `parseConfig` (Task 2).
- Produces:

```ts
// src/db/migrations.ts
export const MIGRATIONS: string[];              // index i upgrades schema to version i+1
export function runMigrations(sql: SqlStorage): number; // returns resulting version; idempotent
// v1 tables:
//   schema_version(version INTEGER NOT NULL)
//   processed_updates(update_id INTEGER PRIMARY KEY, received_at INTEGER NOT NULL, replied_at INTEGER)
//   messages(id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id INTEGER NOT NULL,
//            role TEXT NOT NULL CHECK (role IN ('user','assistant')), text TEXT NOT NULL,
//            update_id INTEGER, created_at INTEGER NOT NULL)
//   index messages_chat ON messages(chat_id, id)

// src/agent/copy.ts
export const COPY: { echo(text: string): string; unsupported: string };
// echo(text)  = "Cepot aktif ✅\nKamu menulis: " + escapeHtml(text)
// unsupported = "Maaf, Cepot belum bisa membaca jenis pesan ini. Kirim pesan teks ya 🙏"

// src/agent/deps.ts
export interface AgentDeps {
  telegram: TelegramClient;
  reply(update: Extract<ParsedUpdate, { kind: "text" }>): Promise<string>; // M1: COPY.echo; Plan 2 replaces
  now(): number;                                                         // ms epoch
}
export function createDeps(env: Env): AgentDeps;

// src/agent/cepot-agent.ts
export class CepotAgent extends Agent<Env> {
  deps?: AgentDeps;                       // tests assign this via runInDurableObject; else lazily createDeps(this.env)
  onStart(): Promise<void>;               // runMigrations(this.ctx.storage.sql); scheduleEvery(86400, "cleanup")
  receiveUpdate(update: ParsedUpdate): Promise<"queued" | "duplicate">;
  handleTurn(update: ParsedUpdate): Promise<void>;
  cleanup(): Promise<void>;               // DELETE processed_updates older than 7 days
}
```

- **`receiveUpdate` rules:**
  - `INSERT OR IGNORE` into `processed_updates`.
  - If no row was inserted → return `"duplicate"`.
  - Otherwise `this.queue("handleTurn", update)` → return `"queued"`.
- **`handleTurn` rules:**
  - If `replied_at` is already set for this `updateId` → return without sending.
  - `kind "unsupported"` → send `COPY.unsupported`.
  - `kind "text"` → store the user message, call `sendChatAction(chatId, "typing")`, get `deps.reply(update)`, send it, store the assistant message.
  - Then set `replied_at = now()`.
  - Telegram errors are re-thrown so the SDK queue retries (default 3 attempts).

- [ ] **Step 1: Write failing tests.** Each test uses a fake `deps` assigned with `runInDurableObject(stub, async (agent) => { agent.deps = fake; … })`. The fake telegram records `sendMessage` calls; `now` is fixed.
  - `runMigrations` twice → returns 1 both times, and `processed_updates` exists.
  - `receiveUpdate(textUpdate)` → `"queued"`. The same update again → `"duplicate"`.
  - `handleTurn(textUpdate {text: "a<b"})`:
    - exactly one `sendMessage(chatId, "Cepot aktif ✅\nKamu menulis: a&lt;b")`
    - `messages` has 2 rows (user, assistant)
    - `replied_at` is set
  - `handleTurn` called twice with the same update → still exactly one `sendMessage`.
  - `handleTurn(unsupportedUpdate)` → one `sendMessage` with `COPY.unsupported`, and no `messages` rows.
  - Fake `sendMessage` throws `TelegramApiError(500)` → `handleTurn` rejects and `replied_at` stays null.
  - `cleanup()` with rows received 8 days and 1 day ago (by `now`) → only the 1-day row remains.
- [ ] **Step 2: Run `npm test -- agent`.** Expected: FAIL.
- [ ] **Step 3: Implement migrations, copy, deps and the agent** as specified. `createDeps` uses `parseConfig(env)` for the token and `telegramApiBase`.
- [ ] **Step 4: Run `npm test` (all) and `npm run typecheck`.** Expected: PASS. Then add the routing assertion deferred from Task 5: the owner's text produces 1 row in `processed_updates`, and a stranger's produces 0. The turn queued by that routing test calls `http://telegram.invalid` and fails, then retries. This is expected, and routing tests must not assert on it.
- [ ] **Step 5: Commit** `feat: CepotAgent skips duplicate updates and replies from a queued turn`.

### Task 7: Setup script

**Files:** Create `scripts/setup-plan.ts` and `scripts/setup.ts`. Test `test/setup-plan.test.ts`.

**Interfaces:**
- Produces:

```ts
export interface SetupAnswers { botToken: string; ownerId: string; helperIds: string }
export interface SetupPlan { secrets: Record<string, string>; webhookPath: string }
export function buildSetupPlan(answers: SetupAnswers, randomToken: () => string): SetupPlan;
// secrets: TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET (randomToken()), WEBHOOK_PATH_SECRET (randomToken()),
//          OWNER_TELEGRAM_ID, HELPER_TELEGRAM_IDS (normalised "222,333" or "")
// webhookPath: "/telegram/" + WEBHOOK_PATH_SECRET
// throws Error("…") naming the bad field when botToken !~ /^\d+:[A-Za-z0-9_-]{30,}$/ or an ID !~ /^\d{1,15}$/
```

- **`setup.ts` (I/O wrapper, no tests):**
  1. Prompt with `node:readline/promises`, reminding the user to send `/start` to their bot first.
  2. `randomToken` = 32 random bytes, base64url.
  3. For each secret, spawn `npx wrangler secret put NAME` with the value on stdin.
  4. Run `npx wrangler deploy` and capture the first `https://…workers.dev` URL.
  5. Call `setWebhook` with `url + webhookPath`, `secret_token`, `allowed_updates: ["message","callback_query"]` and `drop_pending_updates: true`.
  6. Send the owner "Cepot sudah terpasang ✅ Coba kirim pesan apa saja." ("Cepot is installed ✅ Try sending any message.")
  7. Print a done summary without any secret values.

- [ ] **Step 1: Write failing tests.**
  - Valid answers → the plan has 5 secrets, `webhookPath === "/telegram/" + secrets.WEBHOOK_PATH_SECRET`, and `HELPER_TELEGRAM_IDS === "222,333"` for input `" 222 , 333"`.
  - A bad token → throws, and the message mentions "bot token".
  - A bad owner ID → throws.
  - Empty helpers → `""`.
- [ ] **Step 2: Run `npm test -- setup-plan`.** Expected: FAIL.
- [ ] **Step 3: Implement `buildSetupPlan` and the `setup.ts` wrapper.** Use `createTelegramClient` from Task 4 for `setWebhook` and `sendMessage`.
- [ ] **Step 4: Run `npm test -- setup-plan`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: interactive setup that sets secrets, deploys and registers the webhook`.

### Task 8: M1 acceptance on a real Free account

**Files:** Modify `README.md` (a "Quick start (developers)" section: BotFather, finding your user ID with @userinfobot, `npm install`, `npx wrangler login`, `npm run setup`). Create `docs/spike/2026-12-m1-acceptance.md`.

- [ ] **Step 1: Run `npm run setup`** against a Free-plan account. Expected: the deploy URL is printed, the webhook is set, and the owner receives "Cepot sudah terpasang ✅".
- [ ] **Step 2: The owner sends "halo <b>".** Expected: the reply "Cepot aktif ✅ / Kamu menulis: halo <b>" shows the literal `<b>`.
- [ ] **Step 3: A second, non-allowlisted account sends a message.** Expected: no reply.
- [ ] **Step 4: Add the bot to a group and have the owner write there.** Expected: no reply.
- [ ] **Step 5: Replay one update.** Use `curl` to POST the same update JSON twice to the webhook with the correct header. Expected: exactly one reply.
- [ ] **Step 6: Check the webhook timing.** `curl -w "%{time_total}"` on the webhook gives < 1 s, and `getWebhookInfo` shows no `last_error_message`.
- [ ] **Step 7: Record the results** (pass/fail per step, with timings) in `docs/spike/2026-12-m1-acceptance.md`, then commit `docs: M1 acceptance results`.
