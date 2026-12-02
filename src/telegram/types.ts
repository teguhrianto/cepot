export type ChatType = "private" | "group" | "supergroup" | "channel";

interface Base {
  updateId: number;
  chatId: number;
  chatType: ChatType;
  fromId: number;
  messageId: number;
}

/** The subset of a Telegram update Cepot acts on. */
export type ParsedUpdate =
  | (Base & { kind: "text"; text: string })
  /** A new message with no text: photo, voice, sticker, document… */
  | (Base & { kind: "unsupported" })
  /** An inline-button press: a callback_query that carries data and the message the button was on. */
  | (Base & { kind: "button"; callbackQueryId: string; data: string })
  /** edited_message, channel_post, malformed callback_query, service and unknown updates. */
  | { kind: "ignored"; updateId: number };

export type TextUpdate = Extract<ParsedUpdate, { kind: "text" }>;
