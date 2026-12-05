import { generateText, isStepCount, type LanguageModel, type ModelMessage, type ToolSet } from "ai";
import { BudgetExhaustedError, type SubrequestBudget } from "../runtime/budget";
import { AllModelsFailedError, classifyModelError, findBudgetExhausted, type ModelFailure } from "./errors";
import { NOOP_PACER, type Pacer } from "./pacing";
import type { ModelFactory } from "./providers";
import type { ModelSpec, Role, RoleModels } from "./specs";
import type { UsageStore } from "./usage";

/** Always explicit: Workers AI silently defaulted to 256 output tokens in M0. */
export const ROLE_MAX_TOKENS: Record<Role, number> = { chat: 1500, writing: 4096, background: 800 };
export const ATTEMPT_TIMEOUT_MS = 45_000;

export interface GenerateParams {
  system: string;
  messages: ModelMessage[];
  tools?: ToolSet;
}

/** What `generateText` returns for a ToolSet and plain-text output (AI SDK v7's 3-parameter GenerateTextResult). */
export type GenerateResult = Awaited<ReturnType<typeof generateText<ToolSet>>>;

export interface ModelRouterOptions {
  factory: ModelFactory;
  /** The models per role, in order. A function is called on every `generate`, so a `/model` change applies to the next step. */
  roles: RoleModels | (() => RoleModels);
  budget: SubrequestBudget;
  usage: UsageStore;
  /** Per-provider per-minute pacing, awaited before each attempt. Defaults to a no-op. */
  pacer?: Pacer;
}

/**
 * One model step for a role, trying the role's models in order and falling back on any failure.
 * The router does all fallback itself (`maxRetries: 0`). It never spends budget: the counting
 * fetch and AI binding that the factory wires in do. It only refuses to start an attempt the
 * budget can't afford.
 */
export class ModelRouter {
  /** The pacer awaited before each attempt (a no-op when none was configured). */
  readonly pacer: Pacer;

  constructor(private readonly opts: ModelRouterOptions) {
    this.pacer = opts.pacer ?? NOOP_PACER;
  }

  /**
   * @throws BudgetExhaustedError when the budget can't afford the next attempt, or a counted
   *   request was refused mid-attempt. Not a model failure: the caller defers the turn.
   * @throws AllModelsFailedError when every model of the role failed.
   */
  async generate(role: Role, params: GenerateParams): Promise<{ result: GenerateResult; spec: ModelSpec }> {
    const { factory, budget, usage } = this.opts;
    const pacer = this.pacer;
    const roles = typeof this.opts.roles === "function" ? this.opts.roles() : this.opts.roles;
    const failures: ModelFailure[] = [];

    for (const spec of roles[role]) {
      if (!budget.canAfford(1)) throw new BudgetExhaustedError();

      let model: LanguageModel;
      try {
        model = factory(spec);
      } catch (err) {
        // A missing key (or any other setup error): no request went out, so nothing to count.
        rethrowIfBudget(err);
        failures.push({ spec, kind: classifyModelError(err) });
        continue;
      }

      // Only a spec that built a model can make a request, so only those are paced.
      await pacer.wait(spec.provider);

      try {
        const result = await generateText({
          model,
          instructions: params.system, // `system` is deprecated in AI SDK v7; same behaviour
          messages: params.messages,
          tools: params.tools,
          stopWhen: isStepCount(1),
          maxRetries: 0,
          maxOutputTokens: ROLE_MAX_TOKENS[role],
          abortSignal: AbortSignal.timeout(ATTEMPT_TIMEOUT_MS),
        });
        usage.record(
          spec.provider,
          true,
          { input: result.usage.inputTokens ?? 0, output: result.usage.outputTokens ?? 0 },
          spec.model,
        );
        return { result, spec };
      } catch (err) {
        rethrowIfBudget(err);
        usage.record(spec.provider, false);
        failures.push({ spec, kind: classifyModelError(err) });
      }
    }

    throw new AllModelsFailedError(failures);
  }
}

function rethrowIfBudget(err: unknown): void {
  const exhausted = findBudgetExhausted(err);
  if (exhausted) throw exhausted;
}
