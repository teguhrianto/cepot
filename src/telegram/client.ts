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

/** One inline-keyboard button. `data` comes back as the callback query's data; Telegram caps it at 64 bytes. */
export interface InlineButton {
  text: string;
  data: string;
}

const MAX_CALLBACK_DATA_BYTES = 64;

export interface TelegramClient {
  /** Sends `html` (split into several messages if long); the keyboard goes on the last one. Resolves the sent message ids. */
  sendMessage(chatId: number, html: string, buttons?: InlineButton[][]): Promise<number[]>;
  answerCallbackQuery(callbackQueryId: string, text?: string): Promise<void>;
  /** Replaces a message's text and, since no reply_markup is sent, removes its keyboard. */
  editMessageText(chatId: number, messageId: number, html: string): Promise<void>;
  sendChatAction(chatId: number, action: "typing"): Promise<void>;
  setWebhook(url: string, secretToken: string): Promise<void>;
}

interface BotApiResponse {
  ok?: boolean;
  result?: unknown;
  description?: string;
  parameters?: { retry_after?: number };
}

const CANT_PARSE = /can't parse entities/i;

export function createTelegramClient(
  token: string,
  apiBase: string,
  fetchFn: typeof fetch = (input, init) => fetch(input, init),
): TelegramClient {
  async function call(method: string, body: Record<string, unknown>): Promise<unknown> {
    let res: Response;
    try {
      res = await fetchFn(`${apiBase}/bot${token}/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    } catch (err) {
      // The counting fetch refused the request before it went out: the caller defers the work. Checked
      // by name because the Node setup script also uses this client, without the Workers types budget.ts needs.
      if (err instanceof Error && err.name === "BudgetExhaustedError") throw err;
      // The underlying error can contain the request URL, which contains the token.
      throw new TelegramApiError(method, 0, "network error");
    }
    const data = (await res.json().catch(() => ({}))) as BotApiResponse;
    if (!res.ok || data.ok === false) {
      throw new TelegramApiError(method, res.status, data.description ?? "unknown error", data.parameters?.retry_after);
    }
    return data.result;
  }

  function keyboard(buttons: InlineButton[][]) {
    const encoder = new TextEncoder();
    for (const button of buttons.flat()) {
      if (encoder.encode(button.data).length > MAX_CALLBACK_DATA_BYTES) {
        throw new Error(`callback data exceeds ${MAX_CALLBACK_DATA_BYTES} bytes`);
      }
    }
    return { inline_keyboard: buttons.map((row) => row.map((b) => ({ text: b.text, callback_data: b.data }))) };
  }

  /** Runs `method` with HTML; if Telegram cannot parse it, retries once as plain text. */
  async function callWithHtml(method: string, body: Record<string, unknown>, html: string): Promise<unknown> {
    try {
      return await call(method, { ...body, text: html, parse_mode: "HTML" });
    } catch (err) {
      if (!(err instanceof TelegramApiError && err.status === 400 && CANT_PARSE.test(err.description))) throw err;
      return call(method, { ...body, text: htmlToPlain(html) });
    }
  }

  return {
    async sendMessage(chatId, html, buttons) {
      const markup = buttons && buttons.length > 0 ? keyboard(buttons) : undefined;
      const chunks = splitMessage(html);
      const ids: number[] = [];
      for (const [i, chunk] of chunks.entries()) {
        const body: Record<string, unknown> = { chat_id: chatId };
        if (markup && i === chunks.length - 1) body.reply_markup = markup;
        const sent = (await callWithHtml("sendMessage", body, chunk)) as { message_id?: unknown } | undefined;
        if (typeof sent?.message_id === "number") ids.push(sent.message_id);
      }
      return ids;
    },
    async answerCallbackQuery(callbackQueryId, text) {
      await call("answerCallbackQuery", { callback_query_id: callbackQueryId, ...(text === undefined ? {} : { text }) });
    },
    async editMessageText(chatId, messageId, html) {
      await callWithHtml("editMessageText", { chat_id: chatId, message_id: messageId }, html);
    },
    sendChatAction: async (chatId, action) => {
      await call("sendChatAction", { chat_id: chatId, action });
    },
    setWebhook: async (url, secretToken) => {
      await call("setWebhook", {
        url,
        secret_token: secretToken,
        allowed_updates: ["message", "callback_query"],
        drop_pending_updates: true,
      });
    },
  };
}
