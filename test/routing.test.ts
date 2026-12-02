import { exports } from "cloudflare:workers";
import { it, expect } from "vitest";

it("unknown path returns 404", async () => {
  const res = await exports.default.fetch("http://x/");
  expect(res.status).toBe(404);
});
