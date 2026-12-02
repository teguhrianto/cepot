import { MockLanguageModelV4 } from "ai/test";

/** One model call: a text reply, one or more tool calls (optionally after some text), or an Error the call throws. */
export type ScriptedStep =
  | { text: string }
  | { toolCalls: { name: string; input: unknown }[]; text?: string }
  | Error;

type GenerateResult = Awaited<ReturnType<MockLanguageModelV4["doGenerate"]>>;

const USAGE: GenerateResult["usage"] = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 5, text: 5, reasoning: 0 },
};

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
    },
  });
}
