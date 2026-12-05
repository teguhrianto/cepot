import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, it, expect } from "vitest";
import type { CepotAgent } from "../src/agent/cepot-agent";
import { COPY } from "../src/agent/copy";
import { handleCommand } from "../src/agent/commands";
import type { CepotConfig } from "../src/config";
import { HistoryStore } from "../src/history/store";
import { MemoryStore } from "../src/memory/store";
import { loadRoleModels } from "../src/models/specs";
import { UsageStore } from "../src/models/usage";

let n = 0;
const stub = () => env.CEPOT.getByName(`commands-test-${n++}`);

const OWNER = 111;
const HELPER = 222;
const NOW = Date.UTC(2026, 11, 3, 10, 0, 0);

const baseConfig: CepotConfig = {
  telegramToken: "t",
  webhookSecretToken: "h",
  webhookPathSecret: "p",
  ownerId: OWNER,
  helperIds: [HELPER],
  telegramApiBase: "http://telegram.invalid",
  providerKeys: {},
  allowPaidModels: false,
  openRouterDailyCap: 50,
  pack: "general",
  language: "id",
};

async function withCtx(
  fn: (run: (text: string, who?: "owner" | "helper", config?: CepotConfig) => ReturnType<typeof handleCommand>, h: {
    memory: MemoryStore;
    history: HistoryStore;
    usage: UsageStore;
    sql: SqlStorage;
  }) => void | Promise<void>,
) {
  await runInDurableObject(stub(), async (_agent: CepotAgent, state) => {
    const sql = state.storage.sql;
    const memory = new MemoryStore(sql, () => NOW);
    const history = new HistoryStore(sql);
    const usage = new UsageStore(sql, () => NOW);
    const run = (text: string, who: "owner" | "helper" = "owner", config: CepotConfig = baseConfig) => {
      const fromId = who === "owner" ? OWNER : HELPER;
      return handleCommand(text, { chatId: fromId, fromId, isOwner: who === "owner", memory, history, usage, settings: sql, config, copy: COPY });
    };
    await fn(run, { memory, history, usage, sql });
  });
}

const stored = (sql: SqlStorage) => sql.exec<{ value: string }>("SELECT value FROM settings WHERE key = 'models'").toArray()[0]?.value ?? null;

describe("handleCommand", () => {
  it("returns null for non-commands", async () => {
    await withCtx((run) => {
      expect(run("halo")).toBeNull();
      expect(run("  halo /start")).toBeNull();
    });
  });

  it("answers /start and /help with the command list, even with an @BotName suffix", async () => {
    await withCtx((run) => {
      expect(run("/start")?.html).toContain("/memory");
      expect(run("/help")?.html).toContain("/forget");
      expect(run("/help@CepotBot")?.html).toBe(run("/help")?.html);
    });
  });

  it("answers unknown commands", async () => {
    await withCtx((run) => {
      expect(run("/xyz")?.html).toBe(COPY.unknownCommand);
    });
  });

  describe("/memory", () => {
    it("lists workspace and own memories only, never another user's", async () => {
      await withCtx((run, { memory }) => {
        const w = memory.remember("workspace", "fact", "Paket Plus 12 hari");
        const mine = memory.remember(`user:${OWNER}`, "preference", "Panggil saya Pak <Haji>");
        const other = memory.remember("user:999", "fact", "rahasia orang lain");
        const html = run("/memory")!.html;
        expect(html).toContain(`#${w.id} Paket Plus 12 hari`);
        expect(html).toContain(`#${mine.id} Panggil saya Pak &lt;Haji&gt;`);
        expect(html).not.toContain("rahasia");
        expect(html).not.toContain(`#${other.id} `);
      });
    });

    it("says so when there is nothing", async () => {
      await withCtx((run) => {
        expect(run("/memory")?.html).toBe(COPY.memoryEmpty);
      });
    });
  });

  describe("/forget", () => {
    it("creates an approval interaction with no run", async () => {
      await withCtx((run, { memory }) => {
        const m = memory.remember("workspace", "fact", "Harga <b>tetap</b>");
        const r = run(`/forget ${m.id}`)!;
        expect(r.interaction).toEqual({
          kind: "approval",
          chatId: OWNER,
          fromId: OWNER,
          runUpdateId: null,
          toolCallId: null,
          payload: { tool: "forget", input: { id: m.id }, memoryText: "Harga <b>tetap</b>" },
        });
        expect(r.html).toContain(`#${m.id}`);
        expect(r.html).toContain("&lt;b&gt;tetap&lt;/b&gt;");
        expect(r.buttons).toBeUndefined();
      });
    });

    it("allows forgetting one's own user memory", async () => {
      await withCtx((run, { memory }) => {
        const m = memory.remember(`user:${HELPER}`, "fact", "milik helper");
        expect(run(`/forget ${m.id}`, "helper")?.interaction?.payload).toMatchObject({ tool: "forget", input: { id: m.id } });
      });
    });

    it("answers 'not found' for another user's memory, without an interaction", async () => {
      await withCtx((run, { memory }) => {
        const other = memory.remember("user:999", "fact", "rahasia");
        const r = run(`/forget ${other.id}`)!;
        expect(r.html).toBe(COPY.memoryNotFound(other.id));
        expect(r.html).toBe(`Memori #${other.id} tidak ditemukan`);
        expect(r.interaction).toBeUndefined();
        expect(r.html).not.toContain("rahasia");
      });
    });

    it("answers 'not found' for a missing or already deleted memory", async () => {
      await withCtx((run, { memory }) => {
        expect(run("/forget 12345")?.html).toBe("Memori #12345 tidak ditemukan");
        const m = memory.remember("workspace", "fact", "x");
        memory.forget(m.id);
        expect(run(`/forget ${m.id}`)?.interaction).toBeUndefined();
      });
    });

    it("explains the usage for a missing or non-numeric id", async () => {
      await withCtx((run) => {
        for (const text of ["/forget", "/forget abc", "/forget 3x", "/forget -1", "/forget 1 2"]) {
          const r = run(text)!;
          expect(r.html, text).toBe(COPY.forgetUsage);
          expect(r.interaction).toBeUndefined();
        }
      });
    });
  });

  describe("/reset", () => {
    it("creates an approval interaction for resetting the chat", async () => {
      await withCtx((run) => {
        const r = run("/reset")!;
        expect(r.interaction).toEqual({
          kind: "approval",
          chatId: OWNER,
          fromId: OWNER,
          runUpdateId: null,
          toolCallId: null,
          payload: { action: "reset_chat" },
        });
        expect(r.html).toBe(COPY.confirmReset);
      });
    });
  });

  describe("/usage", () => {
    it("shows OpenRouter as calls/cap and other providers as calls", async () => {
      await withCtx((run, { usage }) => {
        for (let i = 0; i < 7; i++) usage.record("openrouter", true);
        usage.record("workers-ai", true);
        usage.record("workers-ai", false);
        const html = run("/usage")!.html;
        expect(html).toContain("openrouter: 7/50");
        expect(html).toContain("workers-ai: 2");
        expect(html).toContain("1 gagal");
      });
    });

    it("says so when nothing was used today", async () => {
      await withCtx((run) => {
        expect(run("/usage")?.html).toBe(COPY.usageEmpty);
      });
    });
  });

  describe("/model", () => {
    it("shows each role's list to anyone", async () => {
      await withCtx((run) => {
        for (const who of ["owner", "helper"] as const) {
          const html = run("/model", who)!.html;
          expect(html).toContain("chat");
          expect(html).toContain("writing");
          expect(html).toContain("background");
          expect(html).toContain("workers-ai/@cf/meta/llama-3.3-70b-instruct-fp8-fast");
        }
      });
    });

    it("refuses a paid model when paid models are off, naming it and ALLOW_PAID_MODELS, and saves nothing", async () => {
      await withCtx((run, { sql }) => {
        const html = run("/model chat anthropic/claude-x")!.html;
        expect(html).toContain("anthropic/claude-x");
        expect(html).toContain("ALLOW_PAID_MODELS");
        expect(stored(sql)).toBeNull();
      });
    });

    it("accepts a paid model when allowed", async () => {
      await withCtx((run, { sql }) => {
        run("/model chat anthropic/claude-x", "owner", { ...baseConfig, allowPaidModels: true });
        expect(JSON.parse(stored(sql)!)).toEqual({ chat: ["anthropic/claude-x"] });
      });
    });

    it("refuses a mix with one paid spec and saves nothing", async () => {
      await withCtx((run, { sql }) => {
        const html = run("/model chat workers-ai/@cf/a, openai/gpt-x")!.html;
        expect(html).toContain("openai/gpt-x");
        expect(stored(sql)).toBeNull();
      });
    });

    it("tells helpers only owners may change models, and saves nothing", async () => {
      await withCtx((run, { sql }) => {
        expect(run("/model chat workers-ai/@cf/a", "helper")?.html).toBe(COPY.ownerOnly);
        expect(run("/model reset", "helper")?.html).toBe(COPY.ownerOnly);
        expect(stored(sql)).toBeNull();
      });
    });

    it("stores a valid free spec, which loadRoleModels reads back", async () => {
      await withCtx((run, { sql }) => {
        const r = run("/model chat workers-ai/@cf/a")!;
        expect(r.html).toContain("workers-ai/@cf/a");
        const { roles } = loadRoleModels(stored(sql), { allowPaid: false, openaiCompatibleFree: false });
        expect(roles.chat).toEqual([{ provider: "workers-ai", model: "@cf/a" }]);
      });
    });

    it("stores several comma-separated specs in order", async () => {
      await withCtx((run, { sql }) => {
        run("/model writing workers-ai/@cf/a, openrouter/x/y:free,workers-ai/@cf/b");
        expect(JSON.parse(stored(sql)!)).toEqual({ writing: ["workers-ai/@cf/a", "openrouter/x/y:free", "workers-ai/@cf/b"] });
      });
    });

    it("rejects any invalid spec, naming it, and saves nothing", async () => {
      await withCtx((run, { sql }) => {
        const html = run("/model chat workers-ai/@cf/a, nonsense, bogus/m")!.html;
        expect(html).toContain("nonsense");
        expect(stored(sql)).toBeNull();
        expect(run("/model chat bogus/m")?.html).toContain("bogus/m");
        expect(stored(sql)).toBeNull();
      });
    });

    it("escapes an invalid spec echoed back", async () => {
      await withCtx((run) => {
        const html = run("/model chat <script>")!.html;
        expect(html).not.toContain("<script>");
        expect(html).toContain("&lt;script&gt;");
      });
    });

    it("rejects an unknown role and a missing spec, saving nothing", async () => {
      await withCtx((run, { sql }) => {
        expect(run("/model foo workers-ai/@cf/a")?.html).toBe(COPY.modelUsage);
        expect(run("/model chat")?.html).toBe(COPY.modelUsage);
        expect(stored(sql)).toBeNull();
      });
    });

    it("keeps other roles' overrides when saving one role", async () => {
      await withCtx((run, { sql }) => {
        run("/model chat workers-ai/@cf/a");
        run("/model background workers-ai/@cf/b");
        run("/model chat workers-ai/@cf/c");
        expect(JSON.parse(stored(sql)!)).toEqual({ chat: ["workers-ai/@cf/c"], background: ["workers-ai/@cf/b"] });
      });
    });

    it("recovers from corrupt stored JSON when saving", async () => {
      await withCtx((run, { sql }) => {
        sql.exec("INSERT INTO settings (key, value) VALUES ('models', 'not json')");
        run("/model chat workers-ai/@cf/a");
        expect(JSON.parse(stored(sql)!)).toEqual({ chat: ["workers-ai/@cf/a"] });
      });
    });

    it("/model reset deletes the override", async () => {
      await withCtx((run, { sql }) => {
        run("/model chat workers-ai/@cf/a");
        expect(stored(sql)).not.toBeNull();
        expect(run("/model reset")?.html).toBe(COPY.modelReset);
        expect(stored(sql)).toBeNull();
      });
    });

    it("shows the stored override when viewing", async () => {
      await withCtx((run) => {
        run("/model chat workers-ai/@cf/zzz");
        expect(run("/model")?.html).toContain("workers-ai/@cf/zzz");
      });
    });
  });
});
