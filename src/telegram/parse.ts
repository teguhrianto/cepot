import type { ChatType, ParsedUpdate } from "./types";

type Obj = Record<string, unknown>;

const CHAT_TYPES: readonly ChatType[] = ["private", "group", "supergroup", "channel"];

function isObj(value: unknown): value is Obj {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value);
}

function isChatType(value: unknown): value is ChatType {
  return typeof value === "string" && (CHAT_TYPES as readonly string[]).includes(value);
}

/** Returns null when the body is not a Telegram update at all. */
export function parseUpdate(body: unknown): ParsedUpdate | null {
  if (!isObj(body) || !isInt(body.update_id)) return null;
  const updateId = body.update_id;
  const ignored: ParsedUpdate = { kind: "ignored", updateId };

  const message = body.message;
  if (!isObj(message)) return ignored;

  const { chat, from, message_id: messageId } = message;
  if (!isObj(chat) || !isInt(chat.id) || !isChatType(chat.type)) return ignored;
  if (!isObj(from) || !isInt(from.id) || !isInt(messageId)) return ignored;

  const base = { updateId, chatId: chat.id, chatType: chat.type, fromId: from.id, messageId };
  if (typeof message.text === "string") return { kind: "text", ...base, text: message.text };
  return { kind: "unsupported", ...base };
}
