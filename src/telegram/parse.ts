import type { ChatType, ParsedUpdate } from "./types";

type Obj = Record<string, unknown>;

const CHAT_TYPES: readonly ChatType[] = ["private", "group", "supergroup", "channel"];

/** Message fields that carry something the user sent. Anything else without text is a service message. */
const CONTENT_FIELDS = [
  "photo",
  "voice",
  "video",
  "video_note",
  "audio",
  "document",
  "sticker",
  "animation",
  "location",
  "venue",
  "contact",
  "poll",
  "dice",
  "story",
] as const;

function isObj(value: unknown): value is Obj {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value);
}

function isChatType(value: unknown): value is ChatType {
  return typeof value === "string" && (CHAT_TYPES as readonly string[]).includes(value);
}

function parseButton(updateId: number, query: Obj): ParsedUpdate | null {
  const { id, from, data, message } = query;
  if (typeof id !== "string" || typeof data !== "string" || !isObj(from) || !isInt(from.id)) return null;
  if (!isObj(message) || !isObj(message.chat) || !isInt(message.chat.id) || !isChatType(message.chat.type)) return null;
  if (!isInt(message.message_id)) return null;
  return {
    kind: "button",
    updateId,
    chatId: message.chat.id,
    chatType: message.chat.type,
    fromId: from.id,
    messageId: message.message_id,
    callbackQueryId: id,
    data,
  };
}

/** Returns null when the body is not a Telegram update at all. */
export function parseUpdate(body: unknown): ParsedUpdate | null {
  if (!isObj(body) || !isInt(body.update_id)) return null;
  const updateId = body.update_id;
  const ignored: ParsedUpdate = { kind: "ignored", updateId };

  if (isObj(body.callback_query)) return parseButton(updateId, body.callback_query) ?? ignored;

  const message = body.message;
  if (!isObj(message)) return ignored;

  const { chat, from, message_id: messageId } = message;
  if (!isObj(chat) || !isInt(chat.id) || !isChatType(chat.type)) return ignored;
  if (!isObj(from) || !isInt(from.id) || !isInt(messageId)) return ignored;

  const base = { updateId, chatId: chat.id, chatType: chat.type, fromId: from.id, messageId };
  if (typeof message.text === "string") return { kind: "text", ...base, text: message.text };
  if (CONTENT_FIELDS.some((field) => field in message)) return { kind: "unsupported", ...base };
  return ignored; // service message: pinned, timer changed, title changed…
}
