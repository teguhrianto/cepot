/**
 * Workers Free allows about 50 outbound subrequests per Durable Object invocation (fetch and
 * Workers AI binding calls both count). We stop at 45 to leave headroom for SDK-internal calls.
 */
export const SUBREQUEST_LIMIT = 45;

export class BudgetExhaustedError extends Error {
  constructor(message = "Subrequest budget exhausted") {
    super(message);
    this.name = "BudgetExhaustedError";
  }
}

export class SubrequestBudget {
  private used = 0;

  constructor(private readonly limit: number = SUBREQUEST_LIMIT) {}

  get spent(): number {
    return this.used;
  }

  remaining(): number {
    return Math.max(0, this.limit - this.used);
  }

  canAfford(n: number): boolean {
    return this.used + n <= this.limit;
  }

  /** Spends `n` subrequests, or throws without spending anything. */
  take(n = 1): void {
    if (!this.canAfford(n)) throw new BudgetExhaustedError();
    this.used += n;
  }

  reset(): void {
    this.used = 0;
  }
}

/** A fetch that spends one subrequest before each call; the inner fetch is never reached when exhausted. */
export function countingFetch(budget: SubrequestBudget, inner: typeof fetch = fetch): typeof fetch {
  return ((...args: Parameters<typeof fetch>) => {
    try {
      budget.take(1);
    } catch (err) {
      return Promise.reject(err);
    }
    return inner(...args);
  }) as typeof fetch;
}

/** Wraps the Workers AI binding so every `run()` spends one subrequest; everything else passes through. */
export function countingAi(budget: SubrequestBudget, ai: Ai): Ai {
  return new Proxy(ai, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (prop === "run" && typeof value === "function") {
        return (...args: unknown[]) => {
          budget.take(1);
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      }
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
