import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, it, expect } from "vitest";
import type { CepotAgent } from "../src/agent/cepot-agent";
import { HistoryStore } from "../src/history/store";

let n = 0;
const stub = () => env.CEPOT.getByName(`history-test-${n++}`);
const NOW = Date.UTC(2026, 11, 3, 10, 0, 0);

function withStore(fn: (store: HistoryStore, sql: SqlStorage) => void): Promise<void> {
  return runInDurableObject(stub(), async (_agent: CepotAgent, state) => {
    fn(new HistoryStore(state.storage.sql), state.storage.sql);
  });
}

function add(sql: SqlStorage, chatId: number, role: "user" | "assistant", text: string, at = NOW, updateId: number | null = null): number {
  return sql
    .exec<{ id: number }>(
      "INSERT INTO messages (chat_id, role, text, html, update_id, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id",
      chatId,
      role,
      text,
      role === "assistant" ? `<b>${text}</b>` : null,
      updateId,
      at,
    )
    .one().id;
}

describe("HistoryStore", () => {
  it("recent returns the last N messages oldest to newest", () =>
    withStore((store, sql) => {
      add(sql, 1, "user", "satu", NOW + 1);
      add(sql, 1, "assistant", "dua", NOW + 2);
      add(sql, 1, "user", "tiga", NOW + 3);
      add(sql, 2, "user", "chat lain");
      const got = store.recent(1, 2);
      expect(got.map((m) => m.text)).toEqual(["dua", "tiga"]);
      expect(got[0]).toMatchObject({ role: "assistant", createdAt: NOW + 2 });
    }));

  it("recent with afterId excludes messages up to and including that id", () =>
    withStore((store, sql) => {
      const a = add(sql, 1, "user", "satu");
      const b = add(sql, 1, "assistant", "dua");
      add(sql, 1, "user", "tiga");
      expect(store.recent(1, 10, a).map((m) => m.text)).toEqual(["dua", "tiga"]);
      expect(store.recent(1, 10, b).map((m) => m.text)).toEqual(["tiga"]);
    }));

  it("summary round-trips and saveSummary overwrites", () =>
    withStore((store) => {
      expect(store.summary(1)).toBeNull();
      store.saveSummary(1, "ringkasan satu", 5, NOW);
      expect(store.summary(1)).toEqual({ text: "ringkasan satu", throughId: 5 });
      store.saveSummary(1, "ringkasan dua", 9, NOW + 1);
      expect(store.summary(1)).toEqual({ text: "ringkasan dua", throughId: 9 });
    }));

  it("unsummarizedCount counts messages after the summary point", () =>
    withStore((store, sql) => {
      const a = add(sql, 1, "user", "satu");
      add(sql, 1, "assistant", "dua");
      add(sql, 1, "user", "tiga");
      add(sql, 2, "user", "chat lain");
      expect(store.unsummarizedCount(1)).toBe(3);
      store.saveSummary(1, "s", a, NOW);
      expect(store.unsummarizedCount(1)).toBe(2);
    }));

  it("search finds paket Turki, newest first, within its own chat", () =>
    withStore((store, sql) => {
      const a = add(sql, 1, "user", "Kemarin aku tanya paket Turki 8 hari");
      add(sql, 1, "assistant", "Harga lain saja");
      const c = add(sql, 1, "assistant", "Paket Turki mulai 20 juta");
      add(sql, 2, "user", "paket Turki di chat lain");
      expect(store.search(1, "paket Turki").map((m) => m.id)).toEqual([c, a]);
      expect(store.search(1, "paket Turki", 1).map((m) => m.id)).toEqual([c]);
    }));

  it("search ranks the best match first even when many newer messages match only part of the query", () =>
    withStore((store, sql) => {
      const a = add(sql, 1, "user", "Kemarin aku tanya paket Turki 8 hari");
      const b = add(sql, 1, "assistant", "Paket Turki mulai 20 juta");
      for (const t of ["paket Reguler", "paket Plus", "paket Reguler 2", "paket Plus 2", "paket Reguler 3", "paket Plus 3"]) add(sql, 1, "user", t);
      const ids = store.search(1, "paket Turki").map((m) => m.id);
      expect(ids.slice(0, 2).sort()).toEqual([a, b].sort());
    }));

  it("search excludes the message of the current update and returns update ids", () =>
    withStore((store, sql) => {
      const a = add(sql, 1, "user", "paket Turki lama", NOW, 11);
      add(sql, 1, "user", "paket Turki sekarang?", NOW, 12);
      const got = store.search(1, "paket Turki", 5, 12);
      expect(got.map((m) => m.id)).toEqual([a]);
      expect(got[0]!.updateId).toBe(11);
      expect(store.search(1, "paket Turki")).toHaveLength(2);
    }));

  it("search never throws on FTS syntax and returns [] for unusable input", () =>
    withStore((store, sql) => {
      add(sql, 1, "user", "halo dunia");
      expect(store.search(1, '"NEAR( AND * ^ -')).toEqual([]);
      expect(store.search(1, "!!!")).toEqual([]);
      expect(store.search(1, 'halo" OR (')).toHaveLength(1);
    }));

  it("clear deletes this chat's messages and summary, and the FTS index", () =>
    withStore((store, sql) => {
      add(sql, 1, "user", "paket Turki");
      add(sql, 2, "user", "paket Turki lain");
      store.saveSummary(1, "s", 1, NOW);
      store.saveSummary(2, "s2", 2, NOW);
      store.clear(1);
      expect(store.recent(1, 10)).toEqual([]);
      expect(store.summary(1)).toBeNull();
      expect(store.search(1, "paket Turki")).toEqual([]);
      const hits = sql.exec<{ rowid: number }>("SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?", '"Turki"').toArray();
      expect(hits).toHaveLength(1);
      expect(store.recent(2, 10)).toHaveLength(1);
      expect(store.summary(2)).not.toBeNull();
    }));

  it("clearAll empties every chat's messages and summaries, and the FTS index", () =>
    withStore((store, sql) => {
      add(sql, 1, "user", "paket Turki");
      add(sql, 2, "user", "paket Turki lain");
      store.saveSummary(1, "s1", 1, NOW);
      store.saveSummary(2, "s2", 2, NOW);
      store.clearAll();
      expect(store.recent(1, 10)).toEqual([]);
      expect(store.recent(2, 10)).toEqual([]);
      expect(store.summary(1)).toBeNull();
      expect(store.summary(2)).toBeNull();
      const hits = sql.exec<{ rowid: number }>("SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?", '"Turki"').toArray();
      expect(hits).toHaveLength(0);
    }));
});

describe("oldestUnsummarized", () => {
  it("returns the oldest messages after afterId in ascending order", async () => {
    await withStore((store, sql) => {
      const ids = [1, 2, 3, 4, 5].map((i) => add(sql, 1, "user", `m${i}`));
      add(sql, 2, "user", "other chat");
      expect(store.oldestUnsummarized(1, 0, 3).map((m) => m.id)).toEqual(ids.slice(0, 3));
      expect(store.oldestUnsummarized(1, ids[1]!, 2).map((m) => m.id)).toEqual(ids.slice(2, 4));
    });
  });
});
