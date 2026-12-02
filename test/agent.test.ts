import { env } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, it, expect } from "vitest";
import { COPY } from "../src/agent/copy";
import type { AgentDeps } from "../src/agent/deps";
import type { CepotAgent } from "../src/agent/cepot-agent";
import { MIGRATIONS, runMigrations } from "../src/db/migrations";
import { TelegramApiError } from "../src/telegram/client";
import type { ParsedUpdate } from "../src/telegram/types";

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;

let n = 0;
const stub = () => env.CEPOT.getByName(`agent-test-${n++}`);

function textUpdate(updateId: number, text = "a<b"): ParsedUpdate {
  return { kind: "text", updateId, chatId: 111, chatType: "private", fromId: 111, messageId: 1, text };
}

interface FakeOptions {
  /** 1-based sendMessage call numbers that throw `error` instead of sending. */
  fail?: number[];
  error?: () => Error;
  reply?: (text: string) => string;
  /** sendChatAction always throws. */
  typingFails?: boolean;
}

/** Fake deps: records successful sends and counts reply generations. */
function fakeDeps({ fail = [], error, reply, typingFails = false }: FakeOptions = {}) {
  const sent: Array<[number, string]> = [];
  let calls = 0;
  const counters = { replies: 0 };
  const deps: AgentDeps = {
    telegram: {
      async sendMessage(chatId, html) {
        calls++;
        if (fail.includes(calls)) throw error?.() ?? new TelegramApiError("sendMessage", 500, "Internal Server Error");
        sent.push([chatId, html]);
        return [calls];
      },
      async answerCallbackQuery() {},
      async editMessageText() {},
      async sendChatAction() {
        if (typingFails) throw new TelegramApiError("sendChatAction", 500, "Internal Server Error");
      },
      async setWebhook() {},
    },
    reply: async (update) => {
      counters.replies++;
      return reply ? reply(update.text) : COPY.echo(update.text);
    },
    now: () => NOW,
  };
  return { deps, sent, counters };
}

const LONG_REPLY = () => "A".repeat(3000) + "\n" + "B".repeat(3000);

function count(state: DurableObjectState, query: string, ...args: SqlStorageValue[]): number {
  return Number(state.storage.sql.exec<{ n: number }>(query, ...args).one().n);
}

describe("migrations", () => {
  it("are idempotent and create processed_updates", async () => {
    await runInDurableObject(stub(), async (_agent: CepotAgent, state) => {
      expect(runMigrations(state.storage)).toBe(2);
      expect(runMigrations(state.storage)).toBe(2);
      expect(count(state, "SELECT COUNT(*) AS n FROM processed_updates")).toBe(0);
    });
  });

  it("roll back a migration that fails halfway, leaving the version unchanged", async () => {
    await runInDurableObject(stub(), async (_agent: CepotAgent, state) => {
      const broken = [MIGRATIONS[0]!, MIGRATIONS[1]!, "CREATE TABLE half_done (x); CREATE TABLE processed_updates (y);"];
      expect(() => runMigrations(state.storage, broken)).toThrow();
      expect(count(state, "SELECT version AS n FROM schema_version")).toBe(2);
      expect(count(state, "SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'half_done'")).toBe(0);
    });
  });
});

describe("CepotAgent", () => {
  it("queues a new update and reports a repeated one as duplicate", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent) => {
      agent.deps = fakeDeps().deps;
      expect(await agent.receiveUpdate(textUpdate(1))).toBe("queued");
      expect(await agent.receiveUpdate(textUpdate(1))).toBe("duplicate");
    });
  });

  it("replies with the escaped echo and stores both messages", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
      const { deps, sent } = fakeDeps();
      agent.deps = deps;
      await agent.receiveUpdate(textUpdate(2));
      await agent.handleTurn(textUpdate(2));
      expect(sent).toEqual([[111, "Cepot aktif ✅\nKamu menulis: a&lt;b"]]);
      expect(count(state, "SELECT COUNT(*) AS n FROM messages WHERE update_id = 2")).toBe(2);
      expect(count(state, "SELECT COUNT(*) AS n FROM processed_updates WHERE update_id = 2 AND replied_at = ?", NOW)).toBe(1);
    });
  });

  it("does not reply twice to the same update", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent) => {
      const { deps, sent } = fakeDeps();
      agent.deps = deps;
      await agent.receiveUpdate(textUpdate(3));
      await agent.handleTurn(textUpdate(3));
      await agent.handleTurn(textUpdate(3));
      expect(sent).toHaveLength(1);
    });
  });

  it("answers unsupported messages politely without storing them", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
      const { deps, sent } = fakeDeps();
      agent.deps = deps;
      const photo: ParsedUpdate = { kind: "unsupported", updateId: 4, chatId: 111, chatType: "private", fromId: 111, messageId: 1 };
      await agent.receiveUpdate(photo);
      await agent.handleTurn(photo);
      expect(sent).toEqual([[111, COPY.unsupported]]);
      expect(count(state, "SELECT COUNT(*) AS n FROM messages")).toBe(0);
    });
  });

  it("rethrows Telegram errors so the queue retries, without marking the update replied", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
      agent.deps = fakeDeps({ fail: [1] }).deps;
      await agent.receiveUpdate(textUpdate(5));
      await expect(agent.handleTurn(textUpdate(5))).rejects.toBeInstanceOf(TelegramApiError);
      expect(count(state, "SELECT COUNT(*) AS n FROM processed_updates WHERE update_id = 5 AND replied_at IS NULL")).toBe(1);
    });
  });

  it("does not store the user message twice when a failed turn is retried", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
      const { deps, sent } = fakeDeps({ fail: [1] });
      agent.deps = deps;
      await agent.receiveUpdate(textUpdate(6));
      await agent.handleTurn(textUpdate(6)).catch(() => {});
      await agent.handleTurn(textUpdate(6));
      expect(sent).toHaveLength(1);
      expect(count(state, "SELECT COUNT(*) AS n FROM messages WHERE update_id = 6 AND role = 'user'")).toBe(1);
    });
  });

  it("resumes a multi-part reply after a failed part without re-sending earlier parts", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent) => {
      const { deps, sent } = fakeDeps({ fail: [2], reply: LONG_REPLY });
      agent.deps = deps;
      await agent.receiveUpdate(textUpdate(20));
      await expect(agent.handleTurn(textUpdate(20))).rejects.toBeInstanceOf(TelegramApiError);
      await agent.handleTurn(textUpdate(20));
      expect(sent.map(([, text]) => text[0])).toEqual(["A", "B"]);
    });
  });

  it("generates the reply once even when sending is retried", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent) => {
      const { deps, counters } = fakeDeps({ fail: [1] });
      agent.deps = deps;
      await agent.receiveUpdate(textUpdate(21));
      await agent.handleTurn(textUpdate(21)).catch(() => {});
      await agent.handleTurn(textUpdate(21));
      expect(counters.replies).toBe(1);
    });
  });

  it("on a 429 waits retry_after via a schedule instead of failing the turn", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
      const { deps, sent } = fakeDeps({
        fail: [1],
        error: () => new TelegramApiError("sendMessage", 429, "Too Many Requests", 3),
      });
      agent.deps = deps;
      await agent.receiveUpdate(textUpdate(22));
      await agent.handleTurn(textUpdate(22)); // resolves: rescheduled, not thrown
      expect(sent).toHaveLength(0);
      expect(agent.getSchedules().some((s) => s.callback === "handleTurn")).toBe(true);
      expect(count(state, "SELECT COUNT(*) AS n FROM processed_updates WHERE update_id = 22 AND replied_at IS NULL")).toBe(1);
      await agent.handleTurn(textUpdate(22)); // the scheduled retry
      expect(sent).toHaveLength(1);
    });
  });

  it("stores history as the plain text people saw, keeping the reply's HTML for re-sending", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
      const { deps, sent } = fakeDeps({ fail: [1] });
      agent.deps = deps;
      await agent.receiveUpdate(textUpdate(24));
      await agent.handleTurn(textUpdate(24)).catch(() => {});
      await agent.handleTurn(textUpdate(24));
      const rows = state.storage.sql
        .exec<{ role: string; text: string; html: string | null }>(
          "SELECT role, text, html FROM messages WHERE update_id = 24 ORDER BY role DESC",
        )
        .toArray();
      expect(rows).toEqual([
        { role: "user", text: "a<b", html: null },
        { role: "assistant", text: "Cepot aktif ✅\nKamu menulis: a<b", html: "Cepot aktif ✅\nKamu menulis: a&lt;b" },
      ]);
      expect(sent).toEqual([[111, "Cepot aktif ✅\nKamu menulis: a&lt;b"]]);
    });
  });

  it("still replies when the typing indicator fails", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent) => {
      const { deps, sent } = fakeDeps({ typingFails: true });
      agent.deps = deps;
      await agent.receiveUpdate(textUpdate(23));
      await agent.handleTurn(textUpdate(23));
      expect(sent).toHaveLength(1);
    });
  });

  it("a queued update is actually delivered to handleTurn by the SDK queue", async () => {
    const agentStub = stub();
    const { deps, sent } = fakeDeps();
    await runInDurableObject(agentStub, async (agent: CepotAgent) => {
      agent.deps = deps;
      expect(await agent.receiveUpdate(textUpdate(25, "lewat antrean"))).toBe("queued");
    });
    for (let i = 0; i < 5 && sent.length === 0; i++) await runDurableObjectAlarm(agentStub);
    expect(sent).toEqual([[111, "Cepot aktif ✅\nKamu menulis: lewat antrean"]]);
  });

  it("cleanup removes processed updates older than 7 days", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
      agent.deps = fakeDeps().deps;
      state.storage.sql.exec("INSERT INTO processed_updates (update_id, received_at) VALUES (?, ?), (?, ?)", 7, NOW - 8 * DAY, 8, NOW - DAY);
      await agent.cleanup();
      const ids = state.storage.sql.exec<{ update_id: number }>("SELECT update_id FROM processed_updates").toArray();
      expect(ids.map((r) => r.update_id)).toEqual([8]);
    });
  });
});
