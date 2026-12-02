import { afterAll, beforeAll } from "vitest";
import { exports } from "cloudflare:workers";

// Warm the worker module graph so the first test's fetch doesn't hit the timeout
// (pattern from the Agents SDK examples).
beforeAll(async () => {
  await exports.default.fetch("http://warmup/");
}, 30_000);

// Let Durable Objects settle before the module is invalidated between files.
afterAll(() => new Promise((resolve) => setTimeout(resolve, 100)));
