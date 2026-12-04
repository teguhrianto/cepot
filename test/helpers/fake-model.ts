import { MockLanguageModelV4 } from "ai/test";

/** One model call: a text reply, one or more tool calls (optionally after some text), or an Error the call throws. */
export type ScriptedStep =
  | { text: string }
  | { toolCalls: { name: string; input: unknown }[]; text?: string }
  | Error;

type GenerateResult = Awaited<ReturnType<MockLanguageModelV4["doGenerate"]>>;
type GenerateOptions = Parameters<MockLanguageModelV4["doGenerate"]>[0];

const USAGE: GenerateResult["usage"] = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 5, text: 5, reasoning: 0 },
};

/** The result of call number `n` (0-based) for `step`. Tool call ids are `call-<n+1>-<i+1>`. */
function toResult(step: ScriptedStep, n: number): GenerateResult {
  if (step instanceof Error) throw step;
  if (!("toolCalls" in step)) {
    return {
      content: [{ type: "text", text: step.text }],
      finishReason: { unified: "stop", raw: "stop" },
      usage: USAGE,
      warnings: [],
    };
  }
  return {
    content: [
      ...(step.text === undefined ? [] : [{ type: "text" as const, text: step.text }]),
      ...step.toolCalls.map((call, i) => ({
        type: "tool-call" as const,
        toolCallId: `call-${n + 1}-${i + 1}`,
        toolName: call.name,
        input: JSON.stringify(call.input ?? {}),
      })),
    ],
    finishReason: { unified: "tool-calls", raw: "tool_calls" },
    usage: USAGE,
    warnings: [],
  };
}

/**
 * A MockLanguageModelV4 that plays `steps` in order, one per call. Running past the script throws.
 * The mock records every call's options in `doGenerateCalls` (e.g. `maxOutputTokens`).
 */
export function scriptedModel(steps: ScriptedStep[], id = "scripted"): MockLanguageModelV4 {
  let next = 0;
  return new MockLanguageModelV4({
    provider: "mock",
    modelId: id,
    doGenerate: async (): Promise<GenerateResult> => {
      const n = next++;
      const step = steps[n];
      if (step === undefined) throw new Error(`scriptedModel "${id}": no step ${n + 1} scripted`);
      return toResult(step, n);
    },
  });
}

/** A MockLanguageModelV4 that decides each step from the prompt it is given. */
export function promptModel(respond: (prompt: GenerateOptions["prompt"]) => ScriptedStep, id = "prompted"): MockLanguageModelV4 {
  let next = 0;
  return new MockLanguageModelV4({
    provider: "mock",
    modelId: id,
    doGenerate: async (options): Promise<GenerateResult> => toResult(respond(options.prompt), next++),
  });
}

/** The text of the last user message in a model prompt (the current turn's text). */
export function lastUserText(prompt: GenerateOptions["prompt"]): string {
  const user = prompt.findLast((m) => m.role === "user");
  if (!user || typeof user.content === "string") return "";
  return user.content.map((p) => (p.type === "text" ? p.text : "")).join("");
}
