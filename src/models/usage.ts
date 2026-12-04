import type { ProviderId } from "./specs";

export interface ProviderUsage {
  provider: ProviderId;
  calls: number;
  failures: number;
}

/** Model calls per provider per UTC day, in usage_daily. `calls` counts every attempt, failed or not. */
export class UsageStore {
  constructor(
    private readonly sql: SqlStorage,
    private readonly now: () => number,
  ) {}

  /** UTC date, "YYYY-MM-DD". */
  private day(): string {
    return new Date(this.now()).toISOString().slice(0, 10);
  }

  record(provider: ProviderId, ok: boolean): void {
    this.sql.exec(
      `INSERT INTO usage_daily (day, provider, calls, failures) VALUES (?, ?, 1, ?)
       ON CONFLICT (day, provider) DO UPDATE SET calls = calls + 1, failures = failures + excluded.failures`,
      this.day(),
      provider,
      ok ? 0 : 1,
    );
  }

  today(): ProviderUsage[] {
    return this.sql
      .exec<{ provider: string; calls: number; failures: number }>(
        "SELECT provider, calls, failures FROM usage_daily WHERE day = ? ORDER BY provider",
        this.day(),
      )
      .toArray()
      .map((r) => ({ provider: r.provider as ProviderId, calls: Number(r.calls), failures: Number(r.failures) }));
  }

  /**
   * True the first time today that OpenRouter calls reach 80% of `cap`, and marks today as warned,
   * so it is true at most once per UTC day. A cap of 0 or less never warns.
   */
  shouldWarnOpenRouter(cap: number): boolean {
    if (!(cap > 0)) return false;
    const day = this.day();
    const row = this.sql
      .exec<{ calls: number; warned: number }>(
        "SELECT calls, warned FROM usage_daily WHERE day = ? AND provider = 'openrouter'",
        day,
      )
      .toArray()[0];
    if (!row || Number(row.warned) !== 0) return false;
    if (Number(row.calls) * 5 < cap * 4) return false; // below 80%, in integers to dodge float rounding
    this.sql.exec("UPDATE usage_daily SET warned = 1 WHERE day = ? AND provider = 'openrouter'", day);
    return true;
  }
}
