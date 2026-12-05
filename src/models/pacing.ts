import type { ProviderId } from "./specs";

const MINUTE_MS = 60_000;

/** Delays each provider independently so it stays at or below its per-minute cap. */
export interface Pacer {
  wait(provider: ProviderId): Promise<void>;
}

/** The default: never delays. Used when no pacer is configured. */
export const NOOP_PACER: Pacer = { wait: () => Promise.resolve() };

/**
 * Per-provider per-minute pacer. `limits` maps a provider to its requests-per-minute cap;
 * a provider that is absent (or has a non-positive limit) is never delayed.
 *
 * Each provider keeps its own last-call time, so one provider's delay never blocks another.
 * `wait` records the time the call is *scheduled* for, not when it finishes, so concurrent
 * and back-to-back calls queue up behind each other instead of all slipping through.
 */
export class ProviderPacer implements Pacer {
  private readonly interval = new Map<ProviderId, number>();
  private readonly last = new Map<ProviderId, number>();

  constructor(limits: Partial<Record<ProviderId, number>>) {
    for (const [provider, rpm] of Object.entries(limits)) {
      if (typeof rpm === "number" && Number.isFinite(rpm) && rpm > 0) {
        this.interval.set(provider as ProviderId, MINUTE_MS / rpm);
      }
    }
  }

  async wait(provider: ProviderId): Promise<void> {
    const interval = this.interval.get(provider);
    if (interval === undefined) return;

    const now = Date.now();
    const previous = this.last.get(provider);
    const scheduled = previous === undefined ? now : Math.max(now, previous + interval);
    this.last.set(provider, scheduled);

    const delay = scheduled - now;
    if (delay > 0) await sleep(delay);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}