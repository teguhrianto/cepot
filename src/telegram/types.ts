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
  /** edited_message, channel_post, callback_query (until M2), service and unknown updates. */
  | { kind: "ignored"; updateId: number };

export type TextUpdate = Extract<ParsedUpdate, { kind: "text" }>;
