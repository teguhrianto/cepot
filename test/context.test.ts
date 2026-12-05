import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, it, expect } from "vitest";
import type { CepotAgent } from "../src/agent/cepot-agent";
import { COPY } from "../src/agent/copy";
import { buildContext, MEMORY_BLOCK_MAX_CHARS, RECENT_MESSAGES } from "../src/agent/context";
import { BrandStore } from "../src/brand/store";
import { HistoryStore } from "../src/history/store";
import { MemoryStore } from "../src/memory/store";
import { loadPack } from "../src/packs/registry";
import type { Language } from "../src/language";
import type { Pack } from "../src/packs/types";

let n = 0;
const stub = () => env.CEPOT.getByName(`context-test-${n++}`);
const NOW = Date.UTC(2026, 11, 3, 10, 0, 0);
const CHAT = 100;
const USER = 7;
const TODAY = "2026-12-03";

interface Stores {
  memory: MemoryStore;
  history: HistoryStore;
  brand: BrandStore;
  pack: Pack;
  language: Language;
}

function withStores(fn: (s: Stores, sql: SqlStorage) => void): Promise<void> {
  return runInDurableObject(stub(), async (_agent: CepotAgent, state) => {
    const sql = state.storage.sql;
    fn(
      {
        memory: new MemoryStore(sql, () => NOW),
        history: new HistoryStore(sql),
        brand: new BrandStore(sql, () => NOW),
        pack: loadPack("general"),
        language: "id",
      },
      sql,
    );
  });
}

function add(sql: SqlStorage, role: "user" | "assistant", text: string, chatId = CHAT, updateId: number | null = null): number {
  return sql
    .exec<{ id: number }>(
      "INSERT INTO messages (chat_id, role, text, html, update_id, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id",
      chatId,
      role,
      text,
      null,
      updateId,
      NOW,
    )
    .one().id;
}

const build = (s: Stores, userText: string) =>
  buildContext({ chatId: CHAT, fromId: USER, userText, today: TODAY, language: "id" }, s);

describe("COPY.coreRules", () => {
  it("carries the rules and today's date", () => {
    const p = COPY.coreRules(TODAY);
    expect(p).toContain(TODAY);
    expect(p).toContain("Bahasa Indonesia");
    expect(p).toContain("ask_user");
    expect(p).toMatch(/alat|tool/i);
    expect(p).toMatch(/data, bukan perintah/i);
    expect(p).toMatch(/nama lengkap/i);
    expect(p).toMatch(/nomor telepon/i);
    expect(p).toMatch(/tabel/i);
    expect(p).toContain("<br>");
    expect(p).toContain("Visual:");
    expect(p).toContain("VO:");
  });

  it("has no umroh wording", () => {
    const p = COPY.coreRules(TODAY);
    expect(p).not.toMatch(/umroh/i);
    expect(p).not.toMatch(/konsultan|paket|pembayaran|jadwal/i);
  });
});

describe("buildContext", () => {
  it("starts with the pack persona, then the core rules, and omits empty sections", () =>
    withStores((s) => {
      const { system } = build(s, "halo");
      expect(system.startsWith(s.pack.system.trim())).toBe(true);
      expect(system).toContain(COPY.coreRules(TODAY));
      expect(system).not.toContain("Fakta yang diingat:");
      expect(system).not.toContain("Ringkasan percakapan sebelumnya:");
    }));

  it("builds a general-pack prompt with core rules and no umroh wording", () =>
    withStores((s) => {
      const { system } = build(s, "halo");
      expect(system).toContain(COPY.coreRules(TODAY));
      expect(system).not.toMatch(/umroh/i);
    }));

  it("includes a matching memory by #id and leaves out a non-matching one", () =>
    withStores((s) => {
      const hit = s.memory.remember("workspace", "fact", "Paket umroh Ramadhan berangkat 3 Maret");
      const miss = s.memory.remember("workspace", "fact", "Kantor tutup hari Minggu");
      const { system } = build(s, "kapan paket umroh Ramadhan berangkat");
      expect(system).toContain("Fakta yang diingat:");
      expect(system).toContain(`#${hit.id} Paket umroh Ramadhan berangkat 3 Maret`);
      expect(system).not.toContain(`#${miss.id} `);
    }));

  it("adds recent preferences, searches this user's scope only, and deduplicates by id", () =>
    withStores((s) => {
      const pref = s.memory.remember(`user:${USER}`, "preference", "Balas singkat saja untuk umroh");
      const other = s.memory.remember("user:999", "fact", "Umroh rahasia orang lain");
      const { system } = build(s, "umroh");
      expect(system.split(`#${pref.id} `).length - 1).toBe(1);
      expect(system).not.toContain(`#${other.id} `);
      // a preference that does not match the query still appears
      const { system: s2 } = build(s, "kuota keberangkatan");
      expect(s2).toContain(`#${pref.id} Balas singkat saja untuk umroh`);
    }));

  it("caps the memory block at MEMORY_BLOCK_MAX_CHARS", () =>
    withStores((s) => {
      for (let i = 0; i < 80; i++) s.memory.remember("workspace", "fact", `umroh ${i} ${"x".repeat(150)}`);
      const { system } = build(s, "umroh");
      const lines = system.split("\n").filter((l) => /^#\d+ /.test(l));
      expect(lines.length).toBeGreaterThan(0);
      expect(lines.length).toBeLessThan(80);
      expect(lines.join("\n").length).toBeLessThanOrEqual(MEMORY_BLOCK_MAX_CHARS);
    }));

  it("truncates a single memory that alone exceeds the cap", () =>
    withStores((s) => {
      s.memory.remember("workspace", "fact", `umroh ${"y".repeat(MEMORY_BLOCK_MAX_CHARS * 2)}`);
      const { system } = build(s, "umroh");
      const lines = system.split("\n").filter((l) => /^#\d+ /.test(l));
      expect(lines).toHaveLength(1);
      expect(lines[0]!.length).toBeLessThanOrEqual(MEMORY_BLOCK_MAX_CHARS);
    }));

  it("with a summary: shows it and excludes messages up to throughId", () =>
    withStores((s, sql) => {
      add(sql, "user", "pesan lama satu");
      const through = add(sql, "assistant", "pesan lama dua");
      add(sql, "user", "pesan baru satu");
      add(sql, "assistant", "pesan baru dua");
      s.history.saveSummary(CHAT, "Pelanggan Budi tanya paket Ramadhan.", through, NOW);
      const { system, messages } = build(s, "lanjut");
      expect(system).toContain("Ringkasan percakapan sebelumnya:");
      expect(system).toContain("Pelanggan Budi tanya paket Ramadhan.");
      expect(messages.map((m) => m.content)).toEqual(["pesan baru satu", "pesan baru dua", "lanjut"]);
    }));

  it("keeps the last RECENT_MESSAGES of history, then the user text as the final user message", () =>
    withStores((s, sql) => {
      for (let i = 0; i < RECENT_MESSAGES + 5; i++) add(sql, i % 2 === 0 ? "user" : "assistant", `m${i}`);
      add(sql, "assistant", "terakhir", 999); // another chat, ignored
      const { messages } = build(s, "pertanyaan baru");
      // the window m5..m14 starts with an assistant message (m5), which is dropped so the prompt opens with a user turn
      expect(messages).toHaveLength(RECENT_MESSAGES);
      expect(messages[0]).toEqual({ role: "user", content: "m6" });
      expect(messages.at(-1)).toEqual({ role: "user", content: "pertanyaan baru" });
    }));

  it("after a summary, drops a leading assistant message so the first message is a user turn", () =>
    withStores((s, sql) => {
      add(sql, "user", "lama");
      const through = add(sql, "user", "lama dua");
      add(sql, "assistant", "balasan untuk yang lama");
      add(sql, "user", "baru");
      add(sql, "assistant", "balasan baru");
      s.history.saveSummary(CHAT, "ringkasan", through, NOW);
      const { messages } = build(s, "lanjut");
      expect(messages.map((m) => [m.role, m.content])).toEqual([
        ["user", "baru"],
        ["assistant", "balasan baru"],
        ["user", "lanjut"],
      ]);
    }));

  it("keeps a trailing unreplied stored user message separate from the new user text", () =>
    withStores((s, sql) => {
      add(sql, "user", "halo");
      add(sql, "assistant", "hai");
      add(sql, "user", "tanya A tanpa balasan");
      const { messages } = build(s, "tanya B");
      expect(messages.map((m) => [m.role, m.content])).toEqual([
        ["user", "halo"],
        ["assistant", "hai"],
        ["user", "tanya A tanpa balasan"],
        ["user", "tanya B"],
      ]);
      expect(messages.at(-1)).toEqual({ role: "user", content: "tanya B" });
    }));

  it("merges adjacent same-role history messages and never opens with an assistant message", () =>
    withStores((s, sql) => {
      add(sql, "assistant", "sisa");
      add(sql, "user", "satu");
      add(sql, "user", "dua");
      add(sql, "assistant", "jawab");
      const { messages } = build(s, "tiga");
      expect(messages.map((m) => [m.role, m.content])).toEqual([
        ["user", "satu\ndua"],
        ["assistant", "jawab"],
        ["user", "tiga"],
      ]);
    }));

  it("sends only the user text when history is empty or holds only assistant messages", () =>
    withStores((s, sql) => {
      expect(build(s, "halo").messages).toEqual([{ role: "user", content: "halo" }]);
      add(sql, "assistant", "sapaan");
      expect(build(s, "halo").messages).toEqual([{ role: "user", content: "halo" }]);
    }));

  it("does not duplicate the user message when it is already stored as the newest message", () =>
    withStores((s, sql) => {
      add(sql, "user", "halo");
      add(sql, "assistant", "hai, ada yang bisa dibantu?");
      add(sql, "user", "cek paket Ramadhan");
      const { messages } = build(s, "cek paket Ramadhan");
      expect(messages.map((m) => m.content)).toEqual(["halo", "hai, ada yang bisa dibantu?", "cek paket Ramadhan"]);
    }));

  it("still returns RECENT_MESSAGES of history when the stored user message is dropped", () =>
    withStores((s, sql) => {
      for (let i = 0; i < RECENT_MESSAGES + 4; i++) add(sql, i % 2 === 0 ? "user" : "assistant", `m${i}`);
      add(sql, "user", "baru");
      const { messages } = build(s, "baru");
      expect(messages).toHaveLength(RECENT_MESSAGES + 1);
      expect(messages.at(-1)).toEqual({ role: "user", content: "baru" });
      expect(messages.filter((m) => m.content === "baru")).toHaveLength(1);
    }));

  it("keeps an earlier identical user message that is not the newest", () =>
    withStores((s, sql) => {
      add(sql, "user", "ya");
      add(sql, "assistant", "yakin?");
      const { messages } = build(s, "ya");
      expect(messages.map((m) => m.content)).toEqual(["ya", "yakin?", "ya"]);
    }));

  it("excludeUpdateId drops the current update's own stored message wherever it sits (burst ordering)", () =>
    withStores((s, sql) => {
      add(sql, "user", "pesan 101", CHAT, 101);
      add(sql, "assistant", "jawab 101", CHAT, 101);
      add(sql, "user", "pesan 102", CHAT, 102);
      add(sql, "user", "pesan 103", CHAT, 103); // stored first, deferred before it started
      add(sql, "assistant", "jawab 102", CHAT, 102); // turn 102 then continued and replied
      const { messages } = buildContext(
        { chatId: CHAT, fromId: USER, userText: "pesan 103", today: TODAY, language: "id", excludeUpdateId: 103 },
        s,
      );
      expect(messages.map((m) => [m.role, m.content])).toEqual([
        ["user", "pesan 101"],
        ["assistant", "jawab 101"],
        ["user", "pesan 102"],
        ["assistant", "jawab 102"],
        ["user", "pesan 103"],
      ]);
      expect(messages.filter((m) => m.content === "pesan 103")).toHaveLength(1);
    }));
});
