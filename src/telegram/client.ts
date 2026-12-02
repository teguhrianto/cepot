import { htmlToPlain, splitMessage } from "./format";

/** A failed Bot API call. The message never includes the bot token. */
export class TelegramApiError extends Error {
  constructor(
    readonly method: string,
    readonly status: number,
    readonly description: string,
    readonly retryAfter?: number,
  ) {
    super(`Telegram ${method} failed (${status}): ${description}`);
    this.name = "TelegramApiError";
  }
}

export interface TelegramClient {
  sendMessage(chatId: number, html: string): Promise<void>;
  sendChatAction(chatId: number, action: "typing"): Promise<void>;
  setWebhook(url: string, secretToken: string): Promise<void>;
}

interface BotApiResponse {
  ok?: boolean;
  description?: string;
  parameters?: { retry_after?: number };
}

const CANT_PARSE = /can't parse entities/i;

export function createTelegramClient(
  token: string,
  apiBase: string,
  fetchFn: typeof fetch = (input, init) => fetch(input, init),
): TelegramClient {
  async function call(method: string, body: Record<string, unknown>): Promise<void> {
    let res: Response;
    try {
      res = await fetchFn(`${apiBase}/bot${token}/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    } catch {
      // The underlying error can contain the request URL, which contains the token.
      throw new TelegramApiError(method, 0, "network error");
    }
    const data = (await res.json().catch(() => ({}))) as BotApiResponse;
    if (!res.ok || data.ok === false) {
      throw new TelegramApiError(method, res.status, data.description ?? "unknown error", data.parameters?.retry_after);
    }
  }

  async function sendChunk(chatId: number, html: string): Promise<void> {
    try {
      await call("sendMessage", { chat_id: chatId, text: html, parse_mode: "HTML" });
    } catch (err) {
      if (!(err instanceof TelegramApiError && err.status === 400 && CANT_PARSE.test(err.description))) throw err;
      await call("sendMessage", { chat_id: chatId, text: htmlToPlain(html) });
    }
  }

  return {
    async sendMessage(chatId, html) {
      for (const chunk of splitMessage(html)) await sendChunk(chatId, chunk);
    },
    sendChatAction: (chatId, action) => call("sendChatAction", { chat_id: chatId, action }),
    setWebhook: (url, secretToken) =>
      call("setWebhook", {
        url,
        secret_token: secretToken,
        allowed_updates: ["message", "callback_query"],
        drop_pending_updates: true,
      }),
  };
}
