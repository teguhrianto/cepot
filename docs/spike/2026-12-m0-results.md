# M0 spike results: Free-plan limits and model choice

*Status: **in progress**. The Workers AI and subrequest probes are done. The OpenRouter probes, the model bake-off and the payment-method question are pending.*

Setup: the throwaway Worker `cepot-spike` (`spike/limits/`) runs a SQLite Durable Object built on the Agents SDK `0.34.1`, on a **Workers Free** account. Each probe is queued with the SDK's `this.queue()`, the same path Cepot's turns use. Measured 2026-12-02.

## 1. Subrequest limit: the most important finding

| Run | Probe | Result |
|---|---|---|
| s1 | 60 sequential `fetch` calls | all 60 succeeded |
| wl1, wc1 | Workers AI loop and context | ok |
| s2 | 60 sequential `fetch` calls | **failed at fetch 51**: "Too many subrequests by single Worker invocation" |
| wl2, wc2 | Workers AI loop and context | **failed instantly**, same error, raised by the Workers AI binding |
| s3 | 60 sequential `fetch` calls | **failed at fetch 1** |
| wl3, wc3 | Workers AI | **failed instantly** |

**Confirmed:**
- **The 50-subrequest cap applies inside a Durable Object** on the Free plan.
- **Workers AI binding calls count toward it**, as well as `fetch` calls.
- **The SDK queue drains several queued items within a single invocation, and they share one budget.** Once it's spent, every later item in that invocation fails immediately. The SDK then retries the failed items in the same invocation, so they fail again and are eventually dropped.

**Hypothesis, not verified:** s1 got past 50 because new RPC calls (the later `start` requests) arrived while it ran, and each incoming event seems to reset the DO's counter. s2 onwards ran with no incoming events, so the strict cap applied.

**What this means for Cepot (Plan 2 must design for it):**
- A turn costs about 2 + (model steps) + (Telegram sends) subrequests. Several messages arriving close together could exhaust one invocation's budget, and every turn after that would fail.
- The spec's "per-invocation subrequest counter, continue in a new invocation" (§5.1) is **required**, not optional. It's also not enough on its own: it must hold **across queue items**, not just within one turn.
- Options to evaluate in Plan 2:
  - (a) A per-invocation budget tracker. When the remaining budget is below a turn's worst case, stop draining and reschedule the rest with `this.schedule(…)` so it starts in a fresh invocation. This needs confirming that a schedule fires in a new invocation.
  - (b) Run each turn from its own incoming event, e.g. the Worker calling `agent.runTurn()` under `ctx.waitUntil`. Limited by `waitUntil`'s post-response time.
  - (c) Keep turns small: at most 6 model steps and few Telegram calls.
- **M1 (echo) risk is low.** A turn uses 2 subrequests, so it would take about 25 messages arriving at the same moment to trip it.

## 2. CPU time

| Where | CPU | Wall | Notes |
|---|---|---|---|
| Worker (webhook-style `fetch` → RPC to the DO) | **1–3 ms** (tail); dashboard **median 1.87 ms** | 0.3–0.9 s (tail); dashboard 388 ms | Under the Free 10 ms limit with a large margin. Dashboard over 35 invocations: 0 errors, **"Exceeded CPU Time Limits: 0"** |
| DO: 6-step tool loop (Workers AI, GLM-4.7-flash) | not captured | 6.7 s | 4 steps, 3 tool calls, **no CPU-limit error** |
| DO: large context (153 KB prompt, 200 rows written and read, one model call) | not captured | 37 s | **No CPU-limit error** |
| DO: 6-step tool loop (OpenRouter, `nvidia/nemotron-3-ultra-550b-a55b:free`) | not captured | 9.6 s | 4 steps, 3 tool calls, **no CPU-limit error** |

**Free models can be unavailable without warning.** Both OpenRouter probes on `google/gemma-4-31b-it:free` failed: "temporarily rate-limited upstream" (Google AI Studio side), even after the AI SDK's 3 attempts. The same probe passed on Nemotron 3 Ultra. Cepot needs the fallback chain from spec §5.1, and its retries must be counted, since each attempt may use daily quota.

**Durable Object metrics** (dashboard → Durable Objects → `SpikeAgent` → Metrics, over all spike activity: 56 requests = 50 RPC + 6 alarms):

| Metric | P50 | P90 | P99 / max | Free-plan limit | Verdict |
|---|---|---|---|---|---|
| CPU time per invocation | 0.65 ms | **10.47 ms** | **29.42 ms** | docs conflict: 10 ms (Workers page) vs 30 s (DO page) | **Exceeded 10 ms with "Exceeded CPU limits: 0", so the 10 ms Workers limit does not apply to DO invocations.** The conflict is resolved in favour of the DO page. |
| Wall time per invocation | 302 ms | 11 s | 27 s | none for DOs | fine |
| Memory | 8.72 MB | 13.68 MB | 13.68 MB | 128 MB | fine |
| Rows read / written (24 h) | 3k / 2k | | | 5M / **100k** per day | 2% of the write budget, including the SDK's own queue/alarm bookkeeping and 600 test inserts |
| Billable duration (24 h) | 11.21 GB-s | | | 13,000 GB-s per day | <0.1% |
| Errors | 1, "client disconnected" | | | | not a limit error |

**6 alarm invocations processed 12 queued probes**, which independently confirms that the SDK queue batches items into one invocation (see §1).

## 3. Payment method
Pending: the owner will check whether Cloudflare asked for a card, and look at Dashboard → Billing.

## 4. Model bake-off

Tooling: `spike/bakeoff/`, with made-up brand "Teh Rina Umroh". Each model gets 3 Indonesian writing tasks and 20 scripted tool turns. A turn is scored on a single model call: expected tool, valid schema, key arguments. Writing quality waits for the consultant's blind rating.

### 4a. Workers AI (done)

| Model | Tools: strict | Tools: lenient¹ | Looked up first² | Avg tool latency | Writing (per task) | Notes |
|---|---|---|---|---|---|---|
| `@cf/meta/llama-3.3-70b-instruct-fp8-fast` | 12/20 | **19/20** | 0 | **2.4 s** | 12–22 s | Sends numbers as strings ("3", "15000000"). Otherwise the right tool and values. |
| `@cf/openai/gpt-oss-120b` | **15/20** | 15/20 | 5 | 3.6 s | 27–32 s | All 5 misses were `list_bookings` before a write: sensible in a multi-step loop |
| `@cf/zai-org/glm-4.7-flash` | 9/20 | 9/20 | 1 | **86 s** (one call 9 min) | ~3 min | Reasoning model: most tokens are hidden thinking. Wrong year on dates ("14 Feb" → 2026-02-14). Unusable for chat. |
| `@cf/aisingapore/gemma-sea-lion-v4-27b-it` | 0/20 | 0/20 | 0 | — | 17–36 s | **No tool calling** on Workers AI ("Bad Request"). Built for Southeast Asian languages: a writing-only candidate, pending the rating. |

¹ Strict, plus numbers sent as numeric strings accepted. ² Failed turns that called `list_bookings` before a write.

### 4b. OpenRouter `:free` (day 1 of ~2–3; resumes after 07:00 WIB)

| Model | Tools: strict | Looked up first² | Avg tool latency | Writing (per task) | Status |
|---|---|---|---|---|---|
| `nvidia/nemotron-3-ultra-550b-a55b:free` | 13/20 | **7** (every miss) | 7.8 s | 96–218 s | **Done.** Every turn was either correct or a sensible lookup-first. Slow for long writing. |
| `nvidia/nemotron-3.5-super-vl:free` | — | — | — | 1/3 done | Resumes tomorrow |
| `google/gemma-4-31b-it:free` | — | — | — | — | **Rate-limited upstream on every attempt today** (Google AI Studio side) |
| `baidu/ernie-5.5-flash-preview:free` | — | — | — | — | **Rate-limited upstream** when its turn came |

**Availability finding:** on day 1, **2 of the 4 free OpenRouter candidates were unavailable all day** because of their upstream providers, not OpenRouter's own cap. The daily allowance (45 calls) ran out after about 1.3 models. This backs up spec §5.1's ordered fallback chain, with Workers AI last, and argues for **at least 2 OpenRouter models plus 2 Workers AI models** in the `chat` role.

### 4c. Lessons for Plan 2 (apply whatever the final model choice)
1. **Resolve dates in code, not in the model.** Tools take what the user said ("14 Feb", "Jumat ini"), and code turns it into the next future date in WIB. GLM produced past dates.
2. **Tool schemas coerce numeric strings** (`z.coerce.number()`): Llama 3.3 goes from 12/20 to 19/20.
3. **Always set `maxOutputTokens`.** Workers AI's OpenAI-compatible endpoint defaulted to **256 tokens** for Llama and gpt-oss and silently truncated replies. A carousel needs about 600–1,600.
4. **Turn off "thinking" for chat**, or avoid reasoning models in the `chat` role. GLM spent most of its time and tokens thinking.
5. **Set `maxRetries: 0` and let Cepot's own router fall back.** The AI SDK's silent retries tripled quota use on a busy free model.
6. **"Look up, then write" is good agent behaviour.** Plan 2's multi-step loop should allow it and not count it against the turn's step budget too harshly.

## 5. Decisions
Pending until sections 2–4 are complete.
