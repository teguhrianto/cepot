import { afterEach, describe, expect, it, vi } from "vitest";
import { ProviderPacer } from "../src/models/pacing";

describe("ProviderPacer", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("spaces two calls to the same provider by its per-minute limit", async () => {
    vi.useFakeTimers();
    // 1 request per minute = a 60s gap between calls to this provider.
    const p = new ProviderPacer({ groq: 1 });
    const t = Date.now();

    await p.wait("groq");
    const second = p.wait("groq");
    await vi.advanceTimersByTimeAsync(60_000);
    await second;

    expect(Date.now() - t).toBeGreaterThanOrEqual(55_000);
  });

  it("does not delay a different provider", async () => {
    vi.useFakeTimers();
    const p = new ProviderPacer({ groq: 1 });
    await p.wait("groq");

    const t = Date.now();
    await p.wait("nvidia");

    expect(Date.now() - t).toBeLessThan(1_000);
  });

  it("resolves immediately for a provider with no configured limit", async () => {
    vi.useFakeTimers();
    const p = new ProviderPacer({ groq: 1 });

    const t = Date.now();
    await p.wait("openrouter");
    await p.wait("openrouter");

    expect(Date.now() - t).toBe(0);
  });

  it("serializes concurrent waits for the same provider", async () => {
    vi.useFakeTimers();
    const p = new ProviderPacer({ groq: 2 }); // 2 per minute = 30s apart
    const t = Date.now();

    const a = p.wait("groq");
    const b = p.wait("groq");
    await vi.advanceTimersByTimeAsync(30_000);
    await Promise.all([a, b]);

    expect(Date.now() - t).toBeGreaterThanOrEqual(29_000);
  });
});