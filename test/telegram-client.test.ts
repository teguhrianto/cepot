import { describe, it, expect } from "vitest";
import { BudgetExhaustedError, countingFetch, SubrequestBudget } from "../src/runtime/budget";
import { createTelegramClient, TelegramApiError } from "../src/telegram/client";

const TOKEN = "123:super-secret-token";
const BASE = "http://telegram.test";

interface Call {
  url: string;
  body: Record<string, unknown>;
}

/** A fake fetch that records calls and answers from a queue of responses (default: ok). */
function fakeFetch(responses: Response[] = []) {
  const calls: Call[] = [];
  const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), body: JSON.parse(String(init?.body)) });
    return responses.shift() ?? Response.json({ ok: true, result: { message_id: 900 + calls.length } });
  }) as typeof fetch;
  return { fn, calls };
}

async function caught(promise: Promise<unknown>): Promise<TelegramApiError> {
  try {
    await promise;
  } catch (e) {
    return e as TelegramApiError;
  }
  throw new Error("expected a rejection");
}

describe("createTelegramClient", () => {
  it("sends HTML messages to the bot API", async () => {
    const { fn, calls } = fakeFetch();
    await createTelegramClient(TOKEN, BASE, fn).sendMessage(42, "<b>halo</b>");
    expect(calls).toEqual([
      { url: `${BASE}/bot${TOKEN}/sendMessage`, body: { chat_id: 42, text: "<b>halo</b>", parse_mode: "HTML" } },
    ]);
  });

  it("falls back to plain text when Telegram cannot parse the HTML", async () => {
    const { fn, calls } = fakeFetch([
      Response.json({ ok: false, description: "Bad Request: can't parse entities" }, { status: 400 }),
    ]);
    await createTelegramClient(TOKEN, BASE, fn).sendMessage(42, "<b>a &lt; b</b>");
    expect(calls).toHaveLength(2);
    expect(calls[1]!.body).toEqual({ chat_id: 42, text: "a < b" });
  });

  it("surfaces Telegram's retry_after on 429", async () => {
    const { fn } = fakeFetch([
      Response.json(
        { ok: false, description: "Too Many Requests", parameters: { retry_after: 3 } },
        { status: 429 },
      ),
    ]);
    const err = await caught(createTelegramClient(TOKEN, BASE, fn).sendMessage(42, "x"));
    expect(err).toBeInstanceOf(TelegramApiError);
    expect(err.retryAfter).toBe(3);
  });

  it("throws on server errors without leaking the token", async () => {
    const { fn } = fakeFetch([Response.json({ ok: false, description: "Internal Server Error" }, { status: 500 })]);
    const err = await caught(createTelegramClient(TOKEN, BASE, fn).sendMessage(42, "x"));
    expect(err).toBeInstanceOf(TelegramApiError);
    expect(err.status).toBe(500);
    expect(err.message).not.toContain(TOKEN);
  });

  it("does not leak the token when the network call itself fails", async () => {
    const failing = (async (input: RequestInfo | URL) => {
      throw new TypeError(`fetch failed for ${String(input)}`);
    }) as typeof fetch;
    const err = await caught(createTelegramClient(TOKEN, BASE, failing).sendMessage(42, "x"));
    expect(err).toBeInstanceOf(TelegramApiError);
    expect(err.message).not.toContain(TOKEN);
  });

  it("passes a request the budget refused through as BudgetExhaustedError, so the caller can defer", async () => {
    const { fn, calls } = fakeFetch();
    const client = createTelegramClient(TOKEN, BASE, countingFetch(new SubrequestBudget(0), fn));
    await expect(client.sendMessage(42, "x")).rejects.toBeInstanceOf(BudgetExhaustedError);
    expect(calls).toHaveLength(0);
  });

  it("sends long text as several messages, in order", async () => {
    const { fn, calls } = fakeFetch();
    const text = ["satu".repeat(1000), "dua".repeat(1100)].join("\n");
    await createTelegramClient(TOKEN, BASE, fn).sendMessage(42, text);
    expect(calls.map((c) => c.body.text)).toEqual(["satu".repeat(1000), "dua".repeat(1100)]);
  });

  it("sends chat actions and registers webhooks", async () => {
    const { fn, calls } = fakeFetch();
    const client = createTelegramClient(TOKEN, BASE, fn);
    await client.sendChatAction(42, "typing");
    await client.setWebhook("https://cepot.example/telegram/p", "hdr");
    expect(calls[0]).toEqual({ url: `${BASE}/bot${TOKEN}/sendChatAction`, body: { chat_id: 42, action: "typing" } });
    expect(calls[1]!.url).toBe(`${BASE}/bot${TOKEN}/setWebhook`);
    expect(calls[1]!.body).toMatchObject({ url: "https://cepot.example/telegram/p", secret_token: "hdr" });
  });

  it("resolves the sent message ids", async () => {
    const { fn } = fakeFetch();
    expect(await createTelegramClient(TOKEN, BASE, fn).sendMessage(42, "x")).toEqual([901]);
  });

  it("sends inline buttons as reply_markup", async () => {
    const { fn, calls } = fakeFetch();
    const ids = await createTelegramClient(TOKEN, BASE, fn).sendMessage(1, "x", [[{ text: "Ya", data: "ap:1:y" }]]);
    expect(ids).toEqual([901]);
    expect(calls[0]!.body).toEqual({
      chat_id: 1,
      text: "x",
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: [[{ text: "Ya", callback_data: "ap:1:y" }]] },
    });
  });

  it("puts the keyboard only on the last chunk", async () => {
    const { fn, calls } = fakeFetch();
    const text = ["satu".repeat(1000), "dua".repeat(1100)].join("\n");
    const ids = await createTelegramClient(TOKEN, BASE, fn).sendMessage(42, text, [[{ text: "Ya", data: "a" }]]);
    expect(ids).toEqual([901, 902]);
    expect(calls[0]!.body).not.toHaveProperty("reply_markup");
    expect(calls[1]!.body).toHaveProperty("reply_markup");
  });

  it("keeps the keyboard when falling back to plain text", async () => {
    const { fn, calls } = fakeFetch([
      Response.json({ ok: false, description: "Bad Request: can't parse entities" }, { status: 400 }),
    ]);
    await createTelegramClient(TOKEN, BASE, fn).sendMessage(42, "<b>x</b>", [[{ text: "Ya", data: "a" }]]);
    expect(calls[1]!.body).toEqual({
      chat_id: 42,
      text: "x",
      reply_markup: { inline_keyboard: [[{ text: "Ya", callback_data: "a" }]] },
    });
  });

  it("rejects callback data over 64 bytes", async () => {
    const { fn, calls } = fakeFetch();
    const client = createTelegramClient(TOKEN, BASE, fn);
    await expect(client.sendMessage(1, "x", [[{ text: "Ya", data: "é".repeat(33) }]])).rejects.toThrow(/64 bytes/);
    expect(calls).toHaveLength(0);
  });

  it("answers callback queries", async () => {
    const { fn, calls } = fakeFetch();
    const client = createTelegramClient(TOKEN, BASE, fn);
    await client.answerCallbackQuery("q1", "Oke");
    await client.answerCallbackQuery("q2");
    expect(calls[0]).toEqual({ url: `${BASE}/bot${TOKEN}/answerCallbackQuery`, body: { callback_query_id: "q1", text: "Oke" } });
    expect(calls[1]!.body).toEqual({ callback_query_id: "q2" });
  });

  it("edits message text, which also removes the keyboard", async () => {
    const { fn, calls } = fakeFetch();
    await createTelegramClient(TOKEN, BASE, fn).editMessageText(42, 7, "<b>selesai</b>");
    expect(calls[0]).toEqual({
      url: `${BASE}/bot${TOKEN}/editMessageText`,
      body: { chat_id: 42, message_id: 7, text: "<b>selesai</b>", parse_mode: "HTML" },
    });
  });
});
