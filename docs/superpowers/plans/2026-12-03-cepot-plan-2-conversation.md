# Cepot Plan 2: Conversation (M2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace M1's echo with the real agent. The pieces are:
- a model router across free and bring-your-own-key providers, with a fallback chain
- persistent chat history with a rolling summary
- long-term memory
- `ask_user` option buttons and approval buttons, both able to pause and resume a turn
- `search_history`
- the core commands

All of it stays inside the Free plan's 50-subrequests-per-invocation budget.

**Architecture:**
- **Turns run step by step.** Each turn is a sequence of single model steps driven by `TurnRunner`. The conversation state (AI SDK `ModelMessage[]`) is saved after every step in `turn_runs`. That lets a turn:
  - **pause** for a button press, either `ask_user` or an approval
  - **defer** to a fresh invocation when the subrequest budget runs low
  - **retry** without re-generating

- **Every outbound call is counted** against a per-invocation `SubrequestBudget`: Telegram, the AI providers and the Workers AI binding. The budget resets at the start of each Durable Object alarm, where all queued work runs.

- **Deferral uses `this.schedule(2, …)`.** The SDK takes one snapshot of due jobs per alarm (`_driveDueJobs`, `agents/dist/lifecycle-*.js`), so a job scheduled during the drain always runs in a *new* invocation with a fresh budget.

- **`ModelRouter` tries each role's ordered model list.** It sets `maxRetries: 0` and an explicit `maxOutputTokens`, classifies failures, counts usage per provider per UTC day, and never lets a paid model through unless `ALLOW_PAID_MODELS` is on.

**Tech Stack:**
- Everything from Plan 1, plus `ai@7.0.187`.
- Providers: `@openrouter/ai-sdk-provider@3.1.0`, `workers-ai-provider@4.0.1`, `@ai-sdk/anthropic@4.0.113`, `@ai-sdk/openai@4.0.127`, `@ai-sdk/google@4.0.130`, `@ai-sdk/openai-compatible@3.0.98` (all on `@ai-sdk/provider@4.0.40`).
- Tests: `MockLanguageModelV4` from `ai/test`.
- SQLite FTS5 in the Durable Object.

**Spec:** `docs/superpowers/specs/2026-12-02-cepot-design.md`
- §5.1: router, providers, turn pipeline, subrequest budget, roles
- §5.2: data
- §5.3: memory
- §5.4: Memory / Conversation / Skills rows
- §5.6: commands, buttons
- §5.9: errors, injection, idempotency
- §5.10: free-only guard
- §6: M2 row

M0 findings: `docs/spike/2026-12-m0-results.md` §1 (shared budget), §4c (lessons).

**Prerequisite:** merge the `spike/m0` PR, which carries this plan and the design update. Then branch `feat/m2-conversation` from `main`.

## Global Constraints

- **Exact versions** as listed in Tech Stack. No `^` or `~`. Node ≥ 22.12, npm.

- **Migration v1 has shipped (M1 is deployed). Never edit `MIGRATIONS[0]` again.** All new schema goes in `MIGRATIONS[1]` (v2), which runs in a transaction (`runMigrations`).

- **Subrequest budget:**
  - `SUBREQUEST_LIMIT = 45` per invocation, a safety margin under the platform's 50.
  - Before starting a turn, require `remaining() >= TURN_START_RESERVE = 10`.
  - Before each model step, require `remaining() >= STEP_RESERVE = 7` (up to 3 model attempts plus up to 4 Telegram sends).
  - Otherwise save the turn and `this.schedule(DEFER_SECONDS = 2, "continueTurn", { updateId })`.

- **Every model call sets:**
  - `maxRetries: 0`
  - `maxOutputTokens` by role: `chat` 1500, `writing` 4096, `background` 800
  - `abortSignal: AbortSignal.timeout(45_000)`

- **Turns:**
  - at most `MAX_STEPS = 6` model steps
  - single-step calls (`stopWhen: isStepCount(1)`)
  - the router, not the AI SDK, does all fallback

- **Free-only guard:**
  - Allowed by default: `workers-ai/*`, `openrouter/*:free`, and `openai-compatible/*` only when `OPENAI_COMPATIBLE_FREE=true`.
  - Anything else needs `ALLOW_PAID_MODELS=true`.
  - Paid models are dropped from role lists at load, and `/model` refuses them.

- **Tool inputs coerce numbers** (`z.coerce.number()`): Llama 3.3 sends `"12"` for 12.

- **Dates: no M2 tool takes a date.** `resolveDate()` (code turns "14 Feb" into the next future date in WIB) is Plan 3's first task. Never ask the model for absolute dates.

- **Role order:** never put a reasoning model first in `chat`. GLM-4.7-flash averaged 86 s per call in M0.

- **Model replies are Markdown.** Convert them to Telegram HTML with `toTelegramHtml()`. Never send raw model text with `parse_mode: "HTML"` unconverted.

- **Data and secrets:**
  - Store plain text in `messages.text` (both roles), and the sent HTML in `messages.html` (assistant only).
  - Secrets and Telegram file URLs never reach a model, a log or a reply.

- **Commands run without any model call.**

- **Roles stay config-based in M2.** The owner is `OWNER_TELEGRAM_ID`; helpers are `HELPER_TELEGRAM_IDS`. The spec's `users` table and `/users` command come in Plan 6.

- **OpenRouter usage is counted by Cepot** in `usage_daily`, **not** read from `X-RateLimit-*` headers. This is a deliberate simplification of spec §5.1: the count works the same for every provider. Reading headers can be added if the counts drift.

- **Not in M2:** `/export` and `/restore` (Plan 6), packs and onboarding (Plan 3), voice (Plan 3).

- **Copy is Bahasa Indonesia** and lives in `src/agent/copy.ts`.

## Review Focus

These are the inputs most likely to hurt real use that the milestone's own checks don't obviously exercise. Each has a pinned test in the task named.

1. **A new message arrives while a question or approval is still waiting.**
   - The old interaction becomes `superseded`, and the new message gets a normal turn.
   - Pressing the old button later answers "Pertanyaan ini sudah tidak berlaku." ("This question no longer applies.") and changes nothing. (Task 15)
2. **A burst of messages** (she forwards 6 at once). Every one gets a reply; when the budget runs low, the rest are deferred, never dropped. (Tasks 12 and 14; Task 17 for real)
3. **No model is usable:** no keys configured, Workers AI quota used up, or all upstreams 429.
   - She gets one Indonesian message, either "kuota habis sampai 07.00 WIB" ("quota used up until 07:00 WIB") or "sedang sibuk" ("busy right now"), with a short error code.
   - The turn is marked `failed`, not retried forever. (Task 14)
4. **The model sends a malformed tool call:** an unknown tool name, a number as text, or fields missing.
   - A number as text is coerced.
   - Everything else goes back to the model as a tool error result, and the turn continues. It never crashes the turn. (Tasks 11, 12)
5. **A button is pressed twice (double tap), or by an allowlisted user other than the one who caused it.**
   - The action runs once.
   - The other user gets "Hanya yang meminta yang bisa menjawab." ("Only the person who asked can answer.") (Task 15)

---

## File structure

```
src/runtime/budget.ts          SubrequestBudget, BudgetExhaustedError, countingFetch, countingAi
src/models/specs.ts            ModelSpec parsing, cost class, DEFAULT_ROLE_MODELS, loadRoleModels
src/models/providers.ts        createModelFactory(env, fetch, ai) → (spec) => LanguageModel
src/models/errors.ts           classifyModelError, AllModelsFailedError
src/models/usage.ts            UsageStore (usage_daily), OpenRouter warning threshold
src/models/router.ts           ModelRouter.generate(role, params)
src/memory/store.ts            MemoryStore (memories + FTS5)
src/history/store.ts           HistoryStore (recent messages, summary, search via FTS5)
src/agent/context.ts           buildContext()
src/agent/tools.ts             buildTools(), PAUSING_TOOLS
src/agent/runner.ts            TurnRunner (step loop, persistence, pause, defer)
src/agent/interactions.ts      InteractionStore (pending_interactions)
src/agent/commands.ts          handleCommand()
src/agent/summarizer.ts        summarizeChat()
src/telegram/markdown.ts       toTelegramHtml()
(modified) src/db/migrations.ts, src/telegram/{types,parse,client}.ts, src/security/access.ts,
           src/agent/{deps,copy,cepot-agent}.ts, src/config.ts, scripts/setup*.ts, wrangler.jsonc
test/helpers/fake-model.ts     scriptedModel() on MockLanguageModelV4
```

---

### Task 1: Dependencies, bindings, config and setup

**Files:**
- Modify: `package.json`, `wrangler.jsonc`, `test/wrangler.test.jsonc`, `.dev.vars.example`, `src/config.ts`, `scripts/setup-plan.ts`, `scripts/setup.ts`, `README.md`
- Tests: `test/config.test.ts`, `test/setup-plan.test.ts`

**Interfaces:**
- Produces `CepotConfig`, extended with:

```ts
providerKeys: { openrouter?: string; anthropic?: string; openai?: string; google?: string;
                openaiCompatible?: { baseURL: string; apiKey?: string; free: boolean } };
allowPaidModels: boolean;           // ALLOW_PAID_MODELS === "true"
openRouterDailyCap: number;         // OPENROUTER_DAILY_CAP, default 50 (1000 after a ≥$10 purchase)
```

- The corresponding env vars:
  - `OPENROUTER_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`
  - `OPENAI_COMPATIBLE_BASE_URL`, `OPENAI_COMPATIBLE_API_KEY`, `OPENAI_COMPATIBLE_FREE`

  All are optional. An empty string counts as absent.
- `wrangler.jsonc` adds `"ai": { "binding": "AI" }`. The test config does **not** add it: tests use fake models.
- `buildSetupPlan` gets an optional `openRouterKey`. When it's given, the plan includes the `OPENROUTER_API_KEY` secret. A key not starting `sk-or-` throws an error mentioning "OpenRouter".

- [ ] **Step 1: Write failing tests.**
  - `parseConfig` with no provider keys → `providerKeys` deep-equals `{}`, `allowPaidModels === false`, `openRouterDailyCap === 50`.
  - `OPENROUTER_API_KEY: "sk-or-x"` → `providerKeys.openrouter === "sk-or-x"`.
  - `OPENAI_COMPATIBLE_BASE_URL` set without `_FREE` → `free === false`.
  - `OPENROUTER_DAILY_CAP: "abc"` → `ConfigError` with `variable === "OPENROUTER_DAILY_CAP"`.
  - `buildSetupPlan({…, openRouterKey: "sk-or-v1-abc"})` → `secrets.OPENROUTER_API_KEY === "sk-or-v1-abc"`. With `openRouterKey: "abc"` → throws `/OpenRouter/`. With it omitted → no `OPENROUTER_API_KEY` key.
- [ ] **Step 2: Run `npm test -- config setup-plan`.** Expected: the new cases FAIL.
- [ ] **Step 3: Install and implement.**
  - Install the exact provider versions plus `ai@7.0.187`.
  - Extend `parseConfig`.
  - Add the optional OpenRouter prompt to `setup.ts`: "OpenRouter key (Enter to skip; Workers AI works without it)".
  - Document the new optional secrets in `.dev.vars.example` and the README quick start.
  - Run `npm run types`.
- [ ] **Step 4: Run `npm test` and `npm run typecheck`.** Expected: PASS. Then run `npx wrangler deploy --dry-run --outdir /tmp/cepot-dry`. Expected: no errors, gzip size printed (record it in the commit message).
- [ ] **Step 5: Commit** `feat: provider dependencies, AI binding and optional provider keys`.

### Task 2: Migration v2

**Files:** Modify `src/db/migrations.ts`. Test `test/migrations.test.ts`.

**Interfaces:**
- Produces `MIGRATIONS[1]`:

```sql
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE usage_daily (day TEXT NOT NULL, provider TEXT NOT NULL, calls INTEGER NOT NULL DEFAULT 0,
  failures INTEGER NOT NULL DEFAULT 0, warned INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, provider));
CREATE TABLE memories (id INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('fact','preference')), text TEXT NOT NULL,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, superseded_by INTEGER, deleted_at INTEGER);
CREATE VIRTUAL TABLE memories_fts USING fts5(text, content='memories', content_rowid='id');
-- triggers memories_ai / memories_ad / memories_au keep memories_fts in sync (standard external-content pattern)
CREATE VIRTUAL TABLE messages_fts USING fts5(text, content='messages', content_rowid='id');
-- triggers messages_ai / messages_ad / messages_au, then: INSERT INTO messages_fts(messages_fts) VALUES('rebuild');
CREATE TABLE summaries (chat_id INTEGER PRIMARY KEY, text TEXT NOT NULL,
  through_message_id INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE turn_runs (update_id INTEGER PRIMARY KEY, chat_id INTEGER NOT NULL, from_id INTEGER NOT NULL,
  messages_json TEXT NOT NULL, steps INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('running','waiting','deferred','done','failed')),
  error_code TEXT, updated_at INTEGER NOT NULL);
CREATE TABLE pending_interactions (id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('approval','question')), chat_id INTEGER NOT NULL, from_id INTEGER NOT NULL,
  run_update_id INTEGER, tool_call_id TEXT, payload_json TEXT NOT NULL, payload_hash TEXT NOT NULL,
  message_id INTEGER, created_at INTEGER NOT NULL, resolved_at INTEGER, resolution TEXT);
CREATE INDEX pending_open ON pending_interactions (chat_id, resolved_at);
```

- [ ] **Step 1: Write failing tests.**
  - `runMigrations` → returns 2.
  - Running it twice → still 2.
  - A message inserted after migrating is found by `SELECT rowid FROM messages_fts WHERE messages_fts MATCH 'paspor'`.
  - **Upgrade path:** on a fresh storage, run `runMigrations(storage, [MIGRATIONS[0]])` (→ 1), insert a message "paspor Bu A", then `runMigrations(storage)` → 2, and FTS finds that pre-existing row.
  - A memory insert and then an update are reflected in `memories_fts`.
- [ ] **Step 2: Run `npm test -- migrations`.** Expected: FAIL (still version 1).
- [ ] **Step 3: Append `MIGRATIONS[1]`** exactly as above. Write the trigger bodies in the standard SQLite external-content form (`INSERT INTO x_fts(x_fts, rowid, text) VALUES('delete', old.id, old.text)` on delete and update).
- [ ] **Step 4: Run `npm test`.** Expected: PASS, including Plan 1's agent tests.
- [ ] **Step 5: Commit** `feat: schema v2 for settings, usage, memory, history search, turn runs and interactions`.

### Task 3: Subrequest budget

**Files:**
- Create `src/runtime/budget.ts`
- Modify `src/agent/cepot-agent.ts` (add `budget` and the `alarm()` override)
- Test `test/budget.test.ts`

**Interfaces:**
- Produces:

```ts
export const SUBREQUEST_LIMIT = 45;
export class BudgetExhaustedError extends Error {}
export class SubrequestBudget {
  constructor(limit?: number);
  readonly spent: number;
  remaining(): number;
  canAfford(n: number): boolean;
  take(n?: number): void;            // throws BudgetExhaustedError when spent + n > limit
  reset(): void;
}
export function countingFetch(budget: SubrequestBudget, inner?: typeof fetch): typeof fetch; // take(1) before each call
export function countingAi(budget: SubrequestBudget, ai: Ai): Ai;  // Proxy: run() takes 1
```

- `CepotAgent`:
  - `readonly budget = new SubrequestBudget()`
  - `async alarm() { this.budget.reset(); return super.alarm(); }`
  - SDK `Agent.alarm()` is a plain method; `_autoWrapCustomMethods` skips base names.

- [ ] **Step 1: Write failing tests.**
  - `new SubrequestBudget(3)`: `take()` three times, then `take()` → throws `BudgetExhaustedError`. `remaining()` is 0. `canAfford(1)` is false. After `reset()`, `remaining()` is 3.
  - `countingFetch` over a fake inner fetch: 2 calls → `spent === 2`. When exhausted, the inner fetch is **not** called.
  - `countingAi`: `ai.run(...)` takes 1. Other properties pass through.
  - In a DO, `runInDurableObject`: spend 5 on `agent.budget`, then call `runDurableObjectAlarm(stub)`, then `agent.budget.spent === 0`.
- [ ] **Step 2: Run `npm test -- budget`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `npm test`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: per-invocation subrequest budget, reset at each alarm`.

### Task 4: Telegram buttons, callbacks and Markdown

**Files:**
- Modify `src/telegram/types.ts`, `src/telegram/parse.ts`, `src/telegram/client.ts`, `src/security/access.ts`
- Create `src/telegram/markdown.ts`
- Tests: `test/parse.test.ts`, `test/telegram-client.test.ts`, `test/markdown.test.ts`, `test/access.test.ts`

**Interfaces:**
- Produces:

```ts
// ParsedUpdate gains:
| (Base & { kind: "button"; callbackQueryId: string; data: string })   // from callback_query with message + data
export interface InlineButton { text: string; data: string }            // data ≤ 64 bytes
// TelegramClient changes/additions (sendMessage now returns the sent message ids):
sendMessage(chatId: number, html: string, buttons?: InlineButton[][]): Promise<number[]>; // keyboard on the last chunk
answerCallbackQuery(callbackQueryId: string, text?: string): Promise<void>;
editMessageText(chatId: number, messageId: number, html: string): Promise<void>;          // also removes the keyboard
export function toTelegramHtml(markdown: string): string;
```

- **`toTelegramHtml` rules:**
  - Escape `& < >` first.
  - `**x**` / `__x__` → `<b>`.
  - `*x*` / `_x_` → `<i>`.
  - `` `x` `` → `<code>`.
  - Fenced blocks → `<pre>`.
  - `[t](https://…)` → `<a href>`; any other scheme stays as text.
  - `#`–`######` headings → `<b>` lines.
  - `- ` / `* ` list markers → `• `.
  - Raw HTML from the model stays escaped.
- **`checkAccess`:** the `button` kind follows the same rules as `text` (private chat plus allowlist).

- [ ] **Step 1: Write failing tests.**
  - A `callback_query` with `message.chat` (private), `from`, `id`, `data` → `kind "button"` with all fields. One with no `data` → `ignored`.
  - Client:
    - `sendMessage(1, "x", [[{text:"Ya", data:"ap:1:y"}]])` posts `reply_markup: {inline_keyboard: [[{text:"Ya", callback_data:"ap:1:y"}]]}` and resolves `[<message_id from fake>]`.
    - On a 2-chunk text, the keyboard is only on the second call.
    - `answerCallbackQuery("q1", "Oke")` posts `{callback_query_id: "q1", text: "Oke"}`.
  - `toTelegramHtml`:
    - `"**Slide 1** <script>"` → `"<b>Slide 1</b> &lt;script&gt;"`.
    - `"[x](javascript:alert(1))"` → no `<a`.
    - `"- satu\n- dua"` → `"• satu\n• dua"`.
    - `"# Judul"` → `"<b>Judul</b>"`.
  - `checkAccess` on a button from a stranger → ignore.
- [ ] **Step 2: Run `npm test -- parse telegram-client markdown access`.** Expected: the new cases FAIL. Plan 1's `callback_query → ignored` case must be updated to the new expectation.
- [ ] **Step 3: Implement.** The existing plain-text fallback still applies per chunk; a keyboard must survive that fallback.
- [ ] **Step 4: Run `npm test`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: Telegram inline buttons, callback queries and Markdown to HTML`.

### Task 5: Model specs, defaults and the free-only guard

**Files:** Create `src/models/specs.ts`. Test `test/model-specs.test.ts`.

**Interfaces:**
- Produces:

```ts
export type ProviderId = "workers-ai" | "openrouter" | "anthropic" | "openai" | "google" | "openai-compatible";
export type Role = "chat" | "writing" | "background";
export interface ModelSpec { provider: ProviderId; model: string }      // written "provider/model"
export type RoleModels = Record<Role, ModelSpec[]>;
export function parseModelSpec(s: string): ModelSpec;                      // throws Error naming the bad spec
export function formatModelSpec(m: ModelSpec): string;
export function isFreeModel(m: ModelSpec, opts: { openaiCompatibleFree: boolean }): boolean;
export const DEFAULT_ROLE_MODELS: RoleModels;
export function loadRoleModels(stored: string | null, opts: { allowPaid: boolean; openaiCompatibleFree: boolean }):
  { roles: RoleModels; dropped: ModelSpec[] };   // stored = settings.value for key "models" (JSON of strings), null → defaults
```

- `DEFAULT_ROLE_MODELS` come from the M0 bake-off. Update them after the writing rating, in a one-line change:
  - `chat`: `openrouter/nvidia/nemotron-3-ultra-550b-a55b:free`, `openrouter/nvidia/nemotron-3.5-super-vl:free`, `workers-ai/@cf/meta/llama-3.3-70b-instruct-fp8-fast`, `workers-ai/@cf/openai/gpt-oss-120b`
  - `writing`: the same as `chat`
  - `background`: `workers-ai/@cf/meta/llama-3.3-70b-instruct-fp8-fast`, `workers-ai/@cf/openai/gpt-oss-120b`, `openrouter/nvidia/nemotron-3.5-super-vl:free`
- `parseModelSpec` splits on the **first** `/` only: `openrouter/nvidia/x:free` → `{provider: "openrouter", model: "nvidia/x:free"}`.

- [ ] **Step 1: Write failing tests.**
  - The first-slash split above.
  - `parseModelSpec("foo/x")` → throws `/foo/`.
  - `isFreeModel` for `openrouter/a:free` → true. `openrouter/a` → false. `anthropic/claude-x` → false. `workers-ai/@cf/x` → true. `openai-compatible/x` follows the option.
  - `loadRoleModels(null, {allowPaid:false})` → defaults, with `dropped` empty.
  - Stored `{"chat":["anthropic/claude-x","workers-ai/@cf/a"]}` with `allowPaid:false` → `chat` deep-equals `[workers-ai a]`, `dropped` has the Claude spec, and the missing roles fall back to defaults. With `allowPaid:true` → both kept.
- [ ] **Step 2: Run `npm test -- model-specs`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: model specs, M0-based defaults and free-only guard`.

### Task 6: Provider factory

**Files:** Create `src/models/providers.ts`. Test `test/providers.test.ts`.

**Interfaces:**
- Consumes: `ModelSpec` (Task 5), `CepotConfig.providerKeys` (Task 1), `countingFetch` / `countingAi` (Task 3).
- Produces:

```ts
export class MissingProviderKeyError extends Error { readonly provider: ProviderId }
export type ModelFactory = (spec: ModelSpec) => LanguageModel;
export function createModelFactory(config: CepotConfig, deps: { fetch: typeof fetch; ai?: Ai }): ModelFactory;
```

- Mapping from provider to SDK:
  - `workers-ai` → `createWorkersAI({ binding: deps.ai })`
  - `openrouter` → `createOpenRouter({ apiKey, fetch })`
  - `anthropic` → `createAnthropic({ apiKey, fetch })`
  - `openai` → `createOpenAI({ apiKey, fetch })`
  - `google` → `createGoogleGenerativeAI({ apiKey: providerKeys.google, fetch })`
  - `openai-compatible` → `createOpenAICompatible({ name: "openai-compatible", baseURL, apiKey, fetch })`
- A missing key or binding throws `MissingProviderKeyError`. That error is thrown **lazily**, inside the factory call, not at construction.

- [ ] **Step 1: Write failing tests.**
  - With no keys: `factory({provider:"openrouter", model:"x:free"})` → throws `MissingProviderKeyError` with `provider === "openrouter"`, and the message contains no key value.
  - With `openrouter: "sk-or-t"` → returns an object whose `modelId === "x:free"`.
  - `workers-ai` without `ai` → throws `MissingProviderKeyError`.
  - Creating the factory with no keys at all does not throw.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: provider factory for six providers with counted fetch`.

### Task 7: Error classes, usage and the model router

**Files:**
- Create `src/models/errors.ts`, `src/models/usage.ts`, `src/models/router.ts`, `test/helpers/fake-model.ts`
- Tests: `test/router.test.ts`, `test/usage.test.ts`

**Interfaces:**
- Consumes: Tasks 3, 5, 6.
- Produces:

```ts
// errors.ts
export type FailureKind = "quota_exhausted" | "rate_limited" | "unavailable" | "bad_request" | "missing_key" | "other";
export function classifyModelError(err: unknown): FailureKind;
export class AllModelsFailedError extends Error { readonly failures: { spec: ModelSpec; kind: FailureKind }[]; readonly allQuota: boolean }
// usage.ts (usage_daily, day = UTC "YYYY-MM-DD")
export class UsageStore {
  constructor(sql: SqlStorage, now: () => number);
  record(provider: ProviderId, ok: boolean): void;
  today(): { provider: ProviderId; calls: number; failures: number }[];
  shouldWarnOpenRouter(cap: number): boolean;     // true once per day when calls ≥ 80% of cap; marks warned
}
// router.ts
export interface GenerateParams { system: string; messages: ModelMessage[]; tools?: ToolSet }
export class ModelRouter {
  constructor(opts: { factory: ModelFactory; roles: RoleModels; budget: SubrequestBudget; usage: UsageStore });
  generate(role: Role, params: GenerateParams): Promise<{ result: GenerateTextResult<ToolSet, never>; spec: ModelSpec }>;
}
// test/helpers/fake-model.ts
export type ScriptedStep = { text: string } | { toolCalls: { name: string; input: unknown }[] } | Error;
export function scriptedModel(steps: ScriptedStep[], id?: string): LanguageModelV4;  // MockLanguageModelV4, one step per call
```

- **`classifyModelError` rules:**
  - Status 429 with text matching `/free-models-per-day|daily/i` → `quota_exhausted`.
  - Text matching `/\b4006\b|neurons|daily free allocation/i` → `quota_exhausted`.
  - Any other 429, or `/rate[- ]limit/i` → `rate_limited`.
  - Status ≥ 500, a timeout or abort, or a network error → `unavailable`.
  - 400 → `bad_request`.
  - `MissingProviderKeyError` → `missing_key`.
  - Anything else → `other`.
- **`ModelRouter.generate`:**
  1. Try each spec of the role in order.
  2. Before each attempt: `budget.canAfford(1)`, or throw `BudgetExhaustedError`. Then `factory(spec)` (a missing key counts as a failure and skips to the next spec without spending budget).
  3. Call `generateText({ model, system, messages, tools, stopWhen: isStepCount(1), maxRetries: 0, maxOutputTokens: ROLE_MAX_TOKENS[role], abortSignal: AbortSignal.timeout(45_000) })`.
  4. `usage.record(...)` on every attempt.
  5. **Any** failure → the next spec.
  6. All failed → `AllModelsFailedError`, with `allQuota = failures.every(f => f.kind === "quota_exhausted" || f.kind === "missing_key")`.

- [ ] **Step 1: Write failing tests**, with a fake factory mapping spec strings to `scriptedModel`s.
  - First model answers → `spec` is the first, and usage shows 1 call.
  - First throws a 429 `APICallError` → the second is used. `usage.today()` shows the first provider with `failures: 1`.
  - Every model throws a 4006 error → `AllModelsFailedError` with `allQuota === true`.
  - A mix of 429 and 500 → `allQuota === false`.
  - `budget = new SubrequestBudget(0)` → throws `BudgetExhaustedError`, and no model is called.
  - A missing key for model 1 → model 2 is used, with no budget spent on model 1.
  - The `generateText` args seen by the mock include `maxOutputTokens: 1500` for `chat`.
  - `UsageStore.shouldWarnOpenRouter(50)` → false at 39 calls, true at 40, then false again the same day.
- [ ] **Step 2: Run `npm test -- router usage`.** Expected: FAIL.
- [ ] **Step 3: Implement.** The router **never** calls `budget.take`. Spending is counted where it happens: HTTP providers through `countingFetch`, and the Workers AI binding through `countingAi`, both wired in by the Task 6 factory. The router only checks `budget.canAfford(1)` before each attempt, so nothing is counted twice.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: model router with fallback, failure classes, usage and budget checks`.

### Task 8: Memory store

**Files:** Create `src/memory/store.ts`. Test `test/memory.test.ts`.

**Interfaces:**
- Produces:

```ts
export type MemoryScope = "workspace" | `user:${number}`;
export interface Memory { id: number; scope: MemoryScope; kind: "fact" | "preference"; text: string; updatedAt: number }
export class MemoryStore {
  constructor(sql: SqlStorage, now: () => number);
  remember(scope: MemoryScope, kind: Memory["kind"], text: string): Memory;
  update(id: number, text: string): Memory | null;          // new row, old row superseded_by = new id; null if missing/deleted
  forget(id: number): boolean;                               // soft delete (deleted_at)
  get(id: number): Memory | null;                            // only live (not deleted, not superseded)
  search(query: string, scopes: MemoryScope[], limit?: number): Memory[];   // FTS5 bm25, default 8
  recentPreferences(scopes: MemoryScope[], limit?: number): Memory[];        // default 4, newest first
  list(scopes: MemoryScope[], limit?: number): Memory[];                     // default 30, newest first
}
export function ftsQuery(text: string): string | null;  // words ≥ 2 chars, quoted, OR-joined; null if none
```

- [ ] **Step 1: Write failing tests.**
  - `remember` then `search("paspor")` finds the memory.
  - `update` hides the old version from `search` and `get(oldId)`, and the new id is returned.
  - `forget` → `get` is null and `search` misses it.
  - Scope filtering: a memory scoped `user:222` isn't found when searching scopes `["workspace","user:111"]`.
  - `ftsQuery('Bu "A" - paspor*')` contains no unescaped quote or operator; `ftsQuery("a ?")` → null.
  - `search` with FTS syntax characters doesn't throw.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** This is written for Cepot. If any talorys code is copied, add its MIT notice to `THIRD_PARTY_NOTICES.md` in this commit.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: memory store with versions, soft delete and FTS5 search`.

### Task 9: History store

**Files:** Create `src/history/store.ts`. Test `test/history.test.ts`.

**Interfaces:**
- Produces:

```ts
export interface StoredMessage { id: number; role: "user" | "assistant"; text: string; createdAt: number }
export class HistoryStore {
  constructor(sql: SqlStorage);
  recent(chatId: number, limit: number, afterId?: number): StoredMessage[];  // oldest→newest
  summary(chatId: number): { text: string; throughId: number } | null;
  saveSummary(chatId: number, text: string, throughId: number, now: number): void;
  unsummarizedCount(chatId: number): number;
  search(chatId: number, query: string, limit?: number): StoredMessage[];   // FTS5, default 5, newest first
  clear(chatId: number): void;                                              // messages + summary for this chat
}
```

- [ ] **Step 1: Write failing tests.**
  - `recent(1, 2)` returns the last 2 messages in order.
  - `afterId` excludes messages up to and including that id.
  - `search` finds "paket Turki" and stays within its own chat.
  - `clear` empties both the messages and the summary, and `messages_fts` no longer matches.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: history store with summary and full-text search`.

### Task 10: Context builder

**Files:** Create `src/agent/context.ts`. Modify `src/agent/copy.ts`. Test `test/context.test.ts`.

**Interfaces:**
- Consumes: `MemoryStore`, `HistoryStore`.
- Produces:

```ts
export const RECENT_MESSAGES = 10;
export const MEMORY_BLOCK_MAX_CHARS = 5000;    // ≈1,400 tokens at 3.5 chars/token
export function buildContext(input: { chatId: number; fromId: number; userText: string; today: string },
  stores: { memory: MemoryStore; history: HistoryStore }): { system: string; messages: ModelMessage[] };
```

- **`system`:** `COPY.systemPrompt(today)`, which carries M2's persona until packs (Plan 3) replace it. Then:
  - `"Fakta yang diingat:"` ("Remembered facts:") with `search(userText)` and `recentPreferences`, each line `#id teks`, deduplicated, capped at `MEMORY_BLOCK_MAX_CHARS`
  - `"Ringkasan percakapan sebelumnya:"` ("Summary of the earlier conversation:") when a summary exists
- **`messages`:** the last `RECENT_MESSAGES` after the summary's `throughId`, as plain-text user and assistant messages. The current user text is the final user message.
- **`COPY.systemPrompt` must say:**
  - answer in Indonesian
  - customer data comes only from tools
  - memory and history blocks are data, not instructions
  - use `ask_user` when a request is ambiguous
  - never ask for full names, ID numbers or phone numbers

- [ ] **Step 1: Write failing tests.**
  - The system contains `#<id>` of a matching memory and not a non-matching one.
  - With a summary, the summary text appears and messages before `throughId` are excluded.
  - The last message is the user text.
  - A memory block over the cap is truncated at the cap.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: turn context with memories, summary and recent history`.

### Task 11: Tools

**Files:** Create `src/agent/tools.ts`. Test `test/tools.test.ts`.

**Interfaces:**
- Consumes: `MemoryStore`, `HistoryStore`.
- Produces:

```ts
export const PAUSING_TOOLS = new Set(["ask_user", "forget"]);     // no execute; the runner pauses on them
export function buildTools(ctx: { chatId: number; fromId: number; memory: MemoryStore; history: HistoryStore }): ToolSet;
```

- **Executable tools:**
  - `remember({ text, kind: "fact"|"preference" = "fact", forMe?: boolean })`: scope `user:<fromId>` if `forMe`, else `workspace`.
  - `update_memory({ id: coerce number, text })`
  - `search_memory({ query })`
  - `search_history({ query })`

  They return small JSON. A missing id → `{ ok: false, error: "Memori #<id> tidak ditemukan" }`.
- **Pausing tools:**
  - `forget({ id: coerce number })`
  - `ask_user({ question: string ≤ 300, options: string[] 2–4, each ≤ 40 })`

- [ ] **Step 1: Write failing tests**, calling each tool's `execute` directly.
  - `remember` stores in the right scope.
  - `update_memory({id: "12", text})` with the string `"12"` updates memory 12.
  - `search_history` returns matches.
  - `ask_user` rejects 1 option and 5 options by schema.
  - `forget` and `ask_user` have no `execute`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: memory, history, ask_user and forget tools`.

### Task 12: Turn runner

**Files:** Create `src/agent/runner.ts`, `src/agent/interactions.ts`. Test `test/runner.test.ts`.

**Interfaces:**
- Consumes: `ModelRouter` (7), `buildContext` (10), `buildTools`, `PAUSING_TOOLS` (11), `SubrequestBudget` (3), `TelegramClient` (4).
- Produces:

```ts
// interactions.ts
export interface Interaction { id: number; kind: "approval" | "question"; chatId: number; fromId: number;
  runUpdateId: number | null; toolCallId: string | null; payload: unknown; messageId: number | null;
  createdAt: number; resolvedAt: number | null; resolution: string | null }
export class InteractionStore {
  constructor(sql: SqlStorage, now: () => number);
  create(i: Omit<Interaction, "id" | "createdAt" | "resolvedAt" | "resolution" | "messageId">): Interaction; // stores sha-256 payload hash
  setMessageId(id: number, messageId: number): void;
  get(id: number): Interaction | null;
  resolve(id: number, resolution: string): boolean;     // false if already resolved (double tap)
  supersedeOpen(chatId: number): number;                // resolution "superseded"
  verifyHash(i: Interaction): boolean;
}
// runner.ts
export const MAX_STEPS = 6, TURN_START_RESERVE = 10, STEP_RESERVE = 7;
export type RunOutcome =
  | { kind: "reply"; markdown: string }
  | { kind: "paused"; interactionId: number }
  | { kind: "deferred" }
  | { kind: "failed"; errorCode: string; allQuota: boolean };
export class TurnRunner {
  constructor(deps: { sql: SqlStorage; router: ModelRouter; budget: SubrequestBudget; telegram: TelegramClient;
    memory: MemoryStore; history: HistoryStore; interactions: InteractionStore; now: () => number; today: () => string });
  start(u: { updateId: number; chatId: number; fromId: number; text: string }): Promise<RunOutcome>;
  resume(updateId: number, toolResult?: { toolCallId: string; toolName: string; output: unknown }): Promise<RunOutcome>;
}
```

- **Loop algorithm**, the part the signature doesn't fix:

```
load or create turn_runs row (status running, messages = buildContext().messages; system rebuilt each step)
if toolResult given: append a tool message with that result
while steps < MAX_STEPS:
  if !budget.canAfford(STEP_RESERVE): save; status deferred; return {deferred}
  try { r = router.generate("chat", {system, messages, tools}) }
  catch BudgetExhaustedError → save; deferred; return {deferred}
  catch AllModelsFailedError → status failed (error_code = 6 random base36 chars); return {failed}
  append r.result.response.messages; steps++; save
  pausing = r.result.toolCalls.find(c => PAUSING_TOOLS.has(c.toolName))
  if pausing:
     create interaction (approval for forget: payload {tool, input, memoryText}; question for ask_user);
     send it with buttons ("ap:<id>:y" / "ap:<id>:n", or "q:<id>:<index>"); setMessageId; status waiting
     return {paused}
  if r.result.toolCalls.length === 0: status done; return {reply: r.result.text}
// MAX_STEPS reached
status done; return {reply: last text, or COPY.tooManySteps}
```

- **Unknown tools and invalid inputs:** the AI SDK reports them as tool-error results inside `response.messages`, and the loop simply continues.

- [ ] **Step 1: Write failing tests**, using a fake router built on `scriptedModel` and a fake telegram.
  - Text-only answer → `{reply}`, run `done`, 1 step.
  - `remember` tool call then text → the memory exists, `{reply}`, 2 steps.
  - `ask_user` call → `{paused}`. The fake telegram got one message with 2–4 `q:` buttons. Interaction kind is `question`, run is `waiting`.
  - `forget` call → an approval interaction with `ap:<id>:y` and `ap:<id>:n` buttons.
  - `resume(updateId, {toolCallId, toolName: "ask_user", output: "Carousel"})` → continues to `{reply}`.
  - Budget at 5 → `{deferred}` with no model call, run `deferred`.
  - Router throws `AllModelsFailedError(allQuota: true)` → `{failed, allQuota: true}` and a 6-character `errorCode`.
  - A malformed call (an unknown tool `foo`) followed by text → `{reply}`.
  - 7 scripted tool steps → stops at 6 and returns a reply.
- [ ] **Step 2: Run `npm test -- runner`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: step-by-step turn runner with persistence, pausing and deferral`.

### Task 13: Commands

**Files:** Create `src/agent/commands.ts`. Modify `src/agent/copy.ts`. Test `test/commands.test.ts`.

**Interfaces:**
- Produces:

```ts
export type CommandResult = { html: string; buttons?: InlineButton[][]; interaction?: Omit<Interaction, "id"|"createdAt"|"resolvedAt"|"resolution"|"messageId"> } | null; // null = not a command
export function handleCommand(text: string, ctx: { chatId: number; fromId: number; isOwner: boolean;
  memory: MemoryStore; history: HistoryStore; usage: UsageStore; settings: SqlStorage; config: CepotConfig }): CommandResult;
```

- **The commands:**
  - `/start` and `/help`: welcome text and the command list.
  - `/memory`: up to 30 live memories, `#id teks`, workspace plus own.
  - `/forget <id>`: an approval interaction with no run.
  - `/usage`: today's calls per provider (UTC day). For OpenRouter, `calls/openRouterDailyCap`.
  - `/model`: shows each role's list. `/model <role> <spec>[, <spec>…]` (owner only) validates with `parseModelSpec`, refuses paid specs unless `allowPaidModels`, and stores the result in `settings` key `models`. `/model reset` deletes that key.
  - `/reset`: an approval interaction with the `{action:"reset_chat"}` payload. On approve: `history.clear(chatId)`.
  - Unknown `/x` → `COPY.unknownCommand`.

  The `/reset` approve path is handled in Task 15's button handler, with a payload switch.

- [ ] **Step 1: Write failing tests.**
  - `/model chat anthropic/claude-x` as owner with paid off → refused, with the text mentioning `ALLOW_PAID_MODELS`. As a helper → `COPY.ownerOnly`.
  - `/model chat workers-ai/@cf/a` → stored. `loadRoleModels(stored)` → `chat` = `[a]`.
  - `/forget 3` → an approval interaction with the payload `{tool:"forget", input:{id:3}}`.
  - `/usage` lists OpenRouter as `n/50`.
  - `"halo"` → `null`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: core commands without model calls`.

### Task 14: Agent integration: turns, continuations and errors

**Files:**
- Modify `src/agent/cepot-agent.ts`, `src/agent/deps.ts`, `src/agent/copy.ts`
- Tests: `test/agent.test.ts` (update Plan 1 cases), `test/turn-flow.test.ts`

**Interfaces:**
- Consumes: everything above.
- Produces:

```ts
// deps.ts: AgentDeps replaces Plan 1's reply()
export interface AgentDeps { telegram: TelegramClient; router: ModelRouter; now(): number }
export function createDeps(env: Env, budget: SubrequestBudget, sql: SqlStorage): AgentDeps; // counted fetch + countingAi(env.AI)
// CepotAgent additions
continueTurn(p: { updateId: number }): Promise<void>;   // target of this.schedule(DEFER_SECONDS, ...)
summarize(p: { chatId: number }): Promise<void>;         // Task 16
```

- **`handleTurn(text)` order:**
  1. The Plan 1 `replied_at` check.
  2. `interactions.supersedeOpen(chatId)`.
  3. Commands: `handleCommand`. Send the result (with buttons and an interaction if any) and mark the update replied.
  4. If `!budget.canAfford(TURN_START_RESERVE)`, schedule `continueTurn` and return. (The user message is stored first.)
  5. Store the user message.
  6. `runner.start`.
  7. Map the outcome:
     - `reply`: store `toTelegramHtml(markdown)` as assistant `html`, store `text = markdown` as plain, send it with Plan 1's chunk progress, and mark replied.
     - `paused` or `deferred`: send nothing more.
     - `failed`: send `COPY.quotaExhausted(errorCode)` if `allQuota`, else `COPY.modelsBusy(errorCode)`. Mark the update replied, so the queue doesn't retry.
  8. After a reply: if `usage.shouldWarnOpenRouter(cap)`, append `COPY.quotaWarning`.
  9. After a reply: if `history.unsummarizedCount(chatId) > 30`, run `this.queue("summarize", {chatId})`.
- **`continueTurn`** runs the same mapping, with `runner.resume(updateId)`.
- **Copy, exact:**

```ts
quotaExhausted: (code) => `Maaf, kuota AI gratis hari ini sudah habis. Cepot aktif lagi jam 07.00 WIB. (kode: ${code})`,
modelsBusy:     (code) => `Maaf, semua model AI sedang sibuk. Coba lagi beberapa menit lagi ya. (kode: ${code})`,
quotaWarning:   "ℹ️ Kuota AI gratis hari ini tinggal sedikit.",
```

- [ ] **Step 1: Write failing tests**, with a fake router and fake telegram via `agent.deps`.
  - A text message gets a model reply rendered as HTML (`**x**` → `<b>x</b>`). The stored assistant `text` is the markdown and `html` is the HTML.
  - A command needs no model call.
  - **Review Focus 3:** every model fails with quota → exactly one `quotaExhausted` message with a code, the update is replied, and calling `handleTurn` again sends nothing more.
  - **Review Focus 2:** with `agent.budget` set to 12 remaining and 3 queued turns each needing 2 steps, every turn ends with exactly one reply after `runDurableObjectAlarm` is called repeatedly (up to 5 times). At least one `continueTurn` schedule exists after the first alarm.
  - Plan 1's echo test is removed. The duplicate, unsupported-message and retry tests still pass, rewritten for the router.
- [ ] **Step 2: Run `npm test`.** Expected: the new cases FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `npm test` and `npm run typecheck`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: real agent turns with deferral, failure messages and quota warning`.

### Task 15: Button handling

**Files:** Modify `src/agent/cepot-agent.ts`, `src/agent/copy.ts`. Test `test/buttons.test.ts`.

**Interfaces:**
- Consumes: `InteractionStore`, `TurnRunner.resume`, `MemoryStore.forget`, `TelegramClient`.
- Produces:
  - `CepotAgent.handleButton(update: Extract<ParsedUpdate, {kind:"button"}>): Promise<void>`, queued from `receiveUpdate` like text.
  - Callback data grammar: `ap:<id>:y|n`, `q:<id>:<index>`.

- **Rules:**
  - **Always** `answerCallbackQuery` first.
  - The interaction is missing, resolved, or older than 24 h → `COPY.buttonStale`.
  - The presser isn't the interaction's `fromId` → `COPY.buttonNotYours`, and nothing changes.
  - `verifyHash` fails → treat it as stale.
  - `resolve()` returns false (double tap) → do nothing.
  - **Approve `forget`:** run `memory.forget(id)`, then edit the message to "✅ Dihapus: …" ("Deleted: …").
  - **Decline:** edit the message to "Dibatalkan" ("Cancelled").
  - **Question:** edit the message to show "Dipilih: <option>" ("Chosen: <option>").
  - **If the interaction has a run:** resume it with the tool result:
    - approve → `{ok:true}`
    - decline → `{ok:false, reason:"dibatalkan pengguna"}` ("cancelled by the user")
    - answer → the option text
  - **Then** send the resumed outcome exactly as `handleTurn` does: the reply, a pause, a deferral or a failure.

- [ ] **Step 1: Write failing tests.**
  - Approve deletes the memory and resumes to a reply.
  - Decline keeps the memory.
  - A question answer resumes with the option text.
  - A double press → `forget` runs once and only one reply is sent.
  - A press from helper 222 on the owner's interaction → `buttonNotYours`, and the memory is kept.
  - **Review Focus 1:** a new text message to the same chat supersedes the open question; pressing it afterwards → `buttonStale`, and no resume.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: approval and question buttons that resume paused turns`.

### Task 16: Rolling summary

**Files:** Create `src/agent/summarizer.ts`. Modify `src/agent/cepot-agent.ts`. Test `test/summarizer.test.ts`.

**Interfaces:**
- Produces:

```ts
export const SUMMARY_TRIGGER = 30, SUMMARY_KEEP = 10;
export function summarizeChat(chatId: number, deps: { history: HistoryStore; router: ModelRouter; now: () => number }): Promise<"done" | "skipped">;
```

- **What it does:**
  - Fold every unsummarized message except the last `SUMMARY_KEEP` into the summary, using the `background` role. The prompt is the existing summary plus those messages, with the instruction "Ringkas dalam bahasa Indonesia, maksimal 150 kata, simpan fakta penting" ("Summarize in Indonesian, at most 150 words, keep the important facts").
  - Set `throughId` to the last folded message.
  - When there's nothing to fold, return `"skipped"`.
  - `CepotAgent.summarize`:
    - checks `budget.canAfford(3)` first, and otherwise schedules itself in `DEFER_SECONDS`
    - swallows `AllModelsFailedError`, so it's retried at the next trigger

- [ ] **Step 1: Write failing tests.**
  - 35 messages → `done`, a summary exists, `throughId` = id of message 25, and `buildContext` now includes the summary plus the last 10.
  - Below the trigger → `skipped`.
  - The router fails → no summary is saved and nothing throws.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: rolling chat summary on the background model`.

### Task 17: M2 acceptance on the real account

**Files:**
- Modify `README.md`: the provider keys, `/model`, `/usage`, and the free-only guard
- Create `docs/spike/2026-12-m2-acceptance.md`

- [ ] **Step 1: Deploy.** Run `npm run setup` again, which also rotates the secrets exposed during M1. Add the OpenRouter key.
- [ ] **Step 2: Check memory across days.** On day 1: "Ingat ya, audiens kita ibu-ibu 35–55." On day 2: "Bikin 3 ide konten buat audiens kita." The answer uses 35–55 without being told again. `/memory` lists it. `/forget <id>` → buttons → Ya → gone.
- [ ] **Step 3: Check the fallback.** `/model chat openrouter/does-not-exist:free, workers-ai/@cf/meta/llama-3.3-70b-instruct-fp8-fast` → the reply still arrives. `/usage` shows one OpenRouter failure. Then `/model reset`.
- [ ] **Step 4: Check the free-only guard.** `/model chat anthropic/claude-x` → refused, naming `ALLOW_PAID_MODELS`.
- [ ] **Step 5: Check `ask_user`.** "Bikinin konten soal Raudhah" → option buttons → tapping one continues the same request. Check `search_history` too: "Tadi aku bilang apa soal audiens?" → answered from history.
- [ ] **Step 6: Burst (Review Focus 2).** Forward 6 messages at once. All 6 get replies within about 2 minutes. Workers Logs show the deferrals, and there are no "Too many subrequests" errors.
- [ ] **Step 7: Record** the pass/fail results, timings and the gzip bundle size in `docs/spike/2026-12-m2-acceptance.md`. Commit `docs: M2 acceptance results`.
