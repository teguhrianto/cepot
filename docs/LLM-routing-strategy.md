# LLM Provider & Routing Strategy

## 1. Objective

Build a multi-provider LLM routing system for our zero-budget, serverless, Hermes-style AI agent.

The system must support two configurable operating profiles:

1. **Maximum Intelligence** – prioritize reasoning quality, coding ability, planning, and reliable tool execution.
2. **Maximum Daily Interactions** – maximize the number of daily interactions while staying within free API quotas.

Both profiles must share the same agent architecture, memory system, tools, and provider adapters. Only the routing strategy should differ.

## 2. Candidate LLM Providers

| Provider | Role | Priority |
|---|---|---|
| OpenRouter | Multi-model gateway and additional fallback | High |
| Google AI Studio | Gemini models; primary reasoning provider | High |
| Groq | Fast inference and alternative open models | High |
| Cloudflare Workers AI | Native Cloudflare inference and fallback | Medium |
| Mistral AI | Alternative provider | Medium |
| NVIDIA NIM | Additional model source | Low |

All providers must be evaluated for actual free-tier availability, quotas, model capabilities, and regional restrictions.

**Important:** Free-tier availability and quotas must be verified against current official documentation. Do not assume that a model or provider will remain free permanently.

## 3. Profile A: Maximum Intelligence

Objective: Maximize response quality and agent capabilities.

| Task | Preferred model strategy |
|---|---|
| Complex reasoning | Strongest available reasoning model |
| Coding and debugging | Strongest available coding model |
| Agent planning | High-capability reasoning model |
| Tool execution | Model with reliable native function calling |
| Memory summarization | Efficient Flash-class model |
| Simple conversations | Fast, lightweight model |

Routing principles:
- Prioritize model capability over speed.
- Escalate difficult tasks to stronger models.
- Use cheaper models for routine operations.
- Preserve enough context for complex reasoning.
- Prefer reliable tool execution over benchmark scores alone.

## 4. Profile B: Maximum Daily Interactions

Objective: Maximize the number of messages and tasks handled using free API quotas.

| Task | Preferred model strategy |
|---|---|
| Simple conversations | Gemini Flash-Lite |
| Intent classification | Small, fast model |
| Memory extraction | Lightweight model |
| Summarization | Lightweight model |
| General reasoning | Groq open model |
| Complex reasoning | Stronger model only when necessary |
| Tool execution | Fast model with compatible function calling |

Routing principles:
- Minimize input and output tokens.
- Avoid sending complete conversation history on every request.
- Retrieve only relevant memories.
- Compact old conversation history.
- Use lightweight models for routine operations.
- Escalate only when task complexity requires it.

## 5. Shared Architecture

Implement a provider-independent LLM router.

Required components:

- **Provider adapters:** Google, Groq, OpenRouter, Cloudflare AI, and future providers.
- **Task classifier:** Identify task complexity and requirements.
- **Model router:** Select provider and model based on profile and task.
- **Quota tracker:** Track RPM, RPD, TPM, TPD, and remaining quotas where available.
- **Fallback manager:** Switch providers when quotas are exhausted or services fail.
- **Context manager:** Optimize conversation history and token consumption.
- **Memory retrieval:** Load relevant persistent memories.
- **Retry mechanism:** Handle temporary failures and rate limits.
- **Model evaluator:** Measure response quality, tool-call success, latency, and token usage.

## 6. Routing Requirements

The router must:

1. Support switching profiles without restarting the agent.
2. Support configurable model priorities.
3. Support multiple fallback providers.
4. Detect quota exhaustion and temporary outages.
5. Avoid infinite retry loops.
6. Track token usage per provider, model, and user.
7. Support model-specific context and output limits.
8. Check tool-calling and structured-output compatibility.
9. Allow providers to be added without changing agent logic.
10. Never assume all OpenAI-compatible APIs behave identically.

## 7. Research Required Before Implementation

### Provider research
- Current official free-tier quotas for Google AI Studio.
- Current official free-tier quotas for Groq.
- Free model availability on OpenRouter.
- Cloudflare Workers AI free allowance.
- Other viable free API providers.
- Daily/monthly quota reset behavior.
- Rate limits and account eligibility.
- Regional availability and restrictions.

### Model research
- Best reasoning model available for free.
- Best coding model available for free.
- Best tool-calling model available for free.
- Best lightweight model for high-volume interactions.
- Context-window limits.
- Multimodal capabilities.
- Function calling reliability.

### Architecture research
- Best way to normalize different provider APIs.
- Handling incompatible tool-calling formats.
- Context compaction and memory retrieval.
- Quota-aware routing algorithms.
- Fallback and retry strategies.
- Preventing duplicate tool execution after retries.

## 8. Benchmarking Requirements

Before selecting final models, benchmark candidates using the same test tasks.

Measure:

| Metric | Purpose |
|---|---|
| Reasoning quality | Evaluate answer correctness |
| Coding quality | Evaluate code generation and debugging |
| Tool-call success | Measure successful tool execution |
| Latency | Measure response speed |
| Input tokens | Measure context consumption |
| Output tokens | Measure generation consumption |
| Daily capacity | Estimate sustainable interactions |
| Reliability | Measure errors and availability |

Use at least 20–30 representative agent tasks.

## 9. Expected Deliverables

Before coding, produce:

1. Updated provider comparison table.
2. Verified free-tier quota comparison.
3. Recommended models for both profiles.
4. Recommended primary and fallback provider order.
5. Provider compatibility matrix.
6. Proposed routing algorithm.
7. Token and quota optimization strategy.
8. Estimated daily interaction capacity under different usage patterns.
9. Final TypeScript provider/router interface.
10. Implementation plan integrated with the serverless agent architecture.

## 10. Important Constraints

- Zero-budget operation is the primary objective.
- Do not depend on paid API usage.
- No single-provider dependency.
- Serverless-compatible architecture.
- TypeScript-first implementation.
- Keep provider integrations modular.
- Prioritize persistent memory and reliable tool execution.
- Do not start implementation until the research and architecture have been validated.

**Final goal:** Build an intelligent, quota-aware, multi-provider LLM system that can operate in both maximum-intelligence and maximum-daily-interaction modes without changing the underlying agent architecture.