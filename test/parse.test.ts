import { describe, it, expect } from "vitest";
import { parseUpdate } from "../src/telegram/parse";

const user = { id: 111, is_bot: false, first_name: "Rina" };
const privateChat = { id: 111, type: "private" };

describe("parseUpdate", () => {
  it("parses a private text message", () => {
    const update = { update_id: 10, message: { message_id: 7, from: user, chat: privateChat, date: 1, text: "halo" } };
    expect(parseUpdate(update)).toEqual({
      kind: "text",
      updateId: 10,
      chatId: 111,
      chatType: "private",
      fromId: 111,
      messageId: 7,
      text: "halo",
    });
  });

  it("marks a photo with a caption as unsupported", () => {
    const update = {
      update_id: 11,
      message: { message_id: 8, from: user, chat: privateChat, date: 1, photo: [{ file_id: "x" }], caption: "lihat" },
    };
    expect(parseUpdate(update)).toEqual({
      kind: "unsupported",
      updateId: 11,
      chatId: 111,
      chatType: "private",
      fromId: 111,
      messageId: 8,
    });
  });

  it.each([
    ["edited_message", { message_id: 1, from: user, chat: privateChat, date: 1, text: "x" }],
    ["channel_post", { message_id: 1, chat: { id: -100, type: "channel" }, date: 1, text: "x" }],
    ["my_chat_member", { chat: privateChat, from: user }],
  ])("ignores %s updates", (field, payload) => {
    expect(parseUpdate({ update_id: 5, [field]: payload })).toEqual({ kind: "ignored", updateId: 5 });
  });

  it("parses a callback query with its message as a button", () => {
    const update = {
      update_id: 20,
      callback_query: { id: "q1", from: user, data: "ap:1:y", message: { message_id: 55, chat: privateChat, date: 1 } },
    };
    expect(parseUpdate(update)).toEqual({
      kind: "button",
      updateId: 20,
      chatId: 111,
      chatType: "private",
      fromId: 111,
      messageId: 55,
      callbackQueryId: "q1",
      data: "ap:1:y",
    });
  });

  it.each([
    ["no data", { id: "q", from: user, message: { message_id: 5, chat: privateChat, date: 1 } }],
    ["no message", { id: "q", from: user, data: "ya" }],
    ["no id", { from: user, data: "ya", message: { message_id: 5, chat: privateChat, date: 1 } }],
    ["no from", { id: "q", data: "ya", message: { message_id: 5, chat: privateChat, date: 1 } }],
  ])("ignores a callback query with %s", (_label, payload) => {
    expect(parseUpdate({ update_id: 21, callback_query: payload })).toEqual({ kind: "ignored", updateId: 21 });
  });

  it.each([
    ["pinned_message", { message_id: 1 }],
    ["message_auto_delete_timer_changed", { message_auto_delete_time: 86400 }],
    ["new_chat_title", "Cepot"],
  ])("ignores a %s service message instead of calling it unsupported", (field, value) => {
    const update = { update_id: 14, message: { message_id: 9, from: user, chat: privateChat, date: 1, [field]: value } };
    expect(parseUpdate(update)).toEqual({ kind: "ignored", updateId: 14 });
  });

  it.each(["voice", "video", "document", "sticker", "location"])("marks a %s message as unsupported", (field) => {
    const update = { update_id: 15, message: { message_id: 9, from: user, chat: privateChat, date: 1, [field]: {} } };
    expect(parseUpdate(update)).toMatchObject({ kind: "unsupported" });
  });

  it("ignores a message with no sender", () => {
    const update = { update_id: 12, message: { message_id: 9, chat: { id: -5, type: "group" }, date: 1, text: "x" } };
    expect(parseUpdate(update)).toEqual({ kind: "ignored", updateId: 12 });
  });

  it.each([[{}], ["str"], [{ update_id: "5" }], [null]])("returns null for malformed body %j", (body) => {
    expect(parseUpdate(body)).toBeNull();
  });

  it("parses a group text message (access is filtered elsewhere)", () => {
    const update = {
      update_id: 13,
      message: { message_id: 3, from: user, chat: { id: -42, type: "group" }, date: 1, text: "halo grup" },
    };
    expect(parseUpdate(update)).toMatchObject({ kind: "text", chatType: "group", chatId: -42 });
  });
});
