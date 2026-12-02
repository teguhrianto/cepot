import { env, exports } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { getAgentByName } from "agents";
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

  // The owner's turn is queued and then fails against http://telegram.invalid; that is expected
  // (workerd logs it as "uncaught" even though the client handles it) and is not asserted on.
  async function processedRows(updateId: number): Promise<number> {
    const main = await getAgentByName(env.CEPOT, "main");
    return runInDurableObject(main, async (_agent, state) =>
      Number(state.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM processed_updates WHERE update_id = ?", updateId).one().n),
    );
  }

  it("a stranger's message returns 200 and never reaches the agent", async () => {
    const update = textUpdate(999);
    expect((await post(update)).status).toBe(200);
    expect(await processedRows(update.update_id)).toBe(0);
  });

  it("the owner's message returns 200 and is recorded once", async () => {
    const update = textUpdate(111);
    expect((await post(update)).status).toBe(200);
    expect((await post(update)).status).toBe(200);
    expect(await processedRows(update.update_id)).toBe(1);
  });

  it.each([
    ["an edited message", (id: number) => ({ update_id: id, edited_message: { message_id: 1, from: { id: 111 }, chat: { id: 111, type: "private" }, date: 1, text: "x" } })],
    // A stranger's button press (the owner's is allowed through since M2) and a press with no data.
    ["a stranger's callback query", (id: number) => ({ update_id: id, callback_query: { id: "q", from: { id: 999 }, data: "ya", message: { message_id: 1, chat: { id: 999, type: "private" } } } })],
    ["a callback query with no data", (id: number) => ({ update_id: id, callback_query: { id: "q", from: { id: 111 }, message: { message_id: 1, chat: { id: 111, type: "private" } } } })],
    ["a stranger's photo", (id: number) => ({ update_id: id, message: { message_id: 1, from: { id: 999 }, chat: { id: 999, type: "private" }, date: 1, photo: [{ file_id: "f" }] } })],
  ])("%s returns 200 and never reaches the agent", async (_label, make) => {
    const update = make(nextUpdateId++);
    expect((await post(update)).status).toBe(200);
    expect(await processedRows(update.update_id)).toBe(0);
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
