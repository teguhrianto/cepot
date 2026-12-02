import { env, exports } from "cloudflare:workers";
import { describe, it, expect, vi } from "vitest";
import worker from "../src/index";

const URL_OK = "http://x/telegram/path-secret";
const HEADER = "X-Telegram-Bot-Api-Secret-Token";

let nextUpdateId = 1000;

function textUpdate(fromId: number, text = "halo") {
  return {
    update_id: nextUpdateId++,
    message: {
      message_id: 1,
      from: { id: fromId, is_bot: false, first_name: "T" },
      chat: { id: fromId, type: "private" },
      date: 1,
      text,
    },
  };
}

function post(body: unknown, url = URL_OK, secret = "hdr-secret") {
  return exports.default.fetch(url, {
    method: "POST",
    headers: { [HEADER]: secret, "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("worker routing", () => {
  it("unknown path returns 404", async () => {
    expect((await exports.default.fetch("http://x/")).status).toBe(404);
  });

  it("GET on the webhook path returns 404", async () => {
    expect((await exports.default.fetch(URL_OK)).status).toBe(404);
  });

  it("POST to a wrong secret path returns 404", async () => {
    expect((await post(textUpdate(111), "http://x/telegram/wrong")).status).toBe(404);
  });

  it("a wrong secret header returns 401", async () => {
    expect((await post(textUpdate(111), URL_OK, "nope")).status).toBe(401);
  });

  it("a body that isn't JSON returns 200 so Telegram doesn't retry", async () => {
    expect((await post("not json")).status).toBe(200);
  });

  it("JSON without update_id returns 200", async () => {
    expect((await post({})).status).toBe(200);
  });

  it("a stranger's message returns 200", async () => {
    expect((await post(textUpdate(999))).status).toBe(200);
  });

  it("the owner's message returns 200", async () => {
    expect((await post(textUpdate(111))).status).toBe(200);
  });

  it("fails closed with 500 when the owner ID is missing, logging only the variable name", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const badEnv = { ...env, OWNER_TELEGRAM_ID: "" } as Env;
    const req = new Request(URL_OK, { method: "POST", headers: { [HEADER]: "hdr-secret" }, body: "{}" }) as Request<
      unknown,
      IncomingRequestCfProperties
    >;
    const res = await worker.fetch(req, badEnv);
    expect(res.status).toBe(500);
    expect(errors).toHaveBeenCalledWith("cepot: config error:", "OWNER_TELEGRAM_ID");
    errors.mockRestore();
  });
});
