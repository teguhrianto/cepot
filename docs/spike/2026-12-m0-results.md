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

`wrangler tail` reports `cpuTime` for Worker invocations only; the Durable Object's invocations didn't appear in the stream. The practical evidence is that no DO invocation failed on CPU. Exact DO CPU figures: pending (dashboard metrics).

## 3. Payment method
Pending: the owner will check whether Cloudflare asked for a card, and look at Dashboard → Billing.

## 4. Model bake-off
Pending: needs an OpenRouter key and a Workers AI token. Tooling: `spike/bakeoff/`.

## 5. Decisions
Pending until sections 2–4 are complete.
