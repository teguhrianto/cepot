import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, it, expect } from "vitest";
import { COPY } from "../src/agent/copy";
import type { AgentDeps } from "../src/agent/deps";
import type { CepotAgent } from "../src/agent/cepot-agent";
import { runMigrations } from "../src/db/migrations";
import { TelegramApiError } from "../src/telegram/client";
import type { ParsedUpdate } from "../src/telegram/types";

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;

let n = 0;
const stub = () => env.CEPOT.getByName(`agent-test-${n++}`);

function textUpdate(updateId: number, text = "a<b"): ParsedUpdate {
  return { kind: "text", updateId, chatId: 111, chatType: "private", fromId: 111, messageId: 1, text };
}

/** Fake deps: records sends; `failSends` makes the first N sendMessage calls throw a 500. */
function fakeDeps(failSends = 0) {
  const sent: Array<[number, string]> = [];
  let failures = failSends;
  const deps: AgentDeps = {
    telegram: {
      async sendMessage(chatId, html) {
        if (failures > 0) {
          failures--;
          throw new TelegramApiError("sendMessage", 500, "Internal Server Error");
        }
        sent.push([chatId, html]);
      },
      async sendChatAction() {},
      async setWebhook() {},
    },
    reply: async (update) => COPY.echo(update.text),
    now: () => NOW,
  };
  return { deps, sent };
}

function count(state: DurableObjectState, query: string, ...args: SqlStorageValue[]): number {
  return Number(state.storage.sql.exec<{ n: number }>(query, ...args).one().n);
}

describe("migrations", () => {
  it("are idempotent and create processed_updates", async () => {
    await runInDurableObject(stub(), async (_agent: CepotAgent, state) => {
      expect(runMigrations(state.storage.sql)).toBe(1);
      expect(runMigrations(state.storage.sql)).toBe(1);
      expect(count(state, "SELECT COUNT(*) AS n FROM processed_updates")).toBe(0);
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
      agent.deps = fakeDeps(1).deps;
      await agent.receiveUpdate(textUpdate(5));
      await expect(agent.handleTurn(textUpdate(5))).rejects.toBeInstanceOf(TelegramApiError);
      expect(count(state, "SELECT COUNT(*) AS n FROM processed_updates WHERE update_id = 5 AND replied_at IS NULL")).toBe(1);
    });
  });

  it("does not store the user message twice when a failed turn is retried", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
      const { deps, sent } = fakeDeps(1);
      agent.deps = deps;
      await agent.receiveUpdate(textUpdate(6));
      await agent.handleTurn(textUpdate(6)).catch(() => {});
      await agent.handleTurn(textUpdate(6));
      expect(sent).toHaveLength(1);
      expect(count(state, "SELECT COUNT(*) AS n FROM messages WHERE update_id = 6 AND role = 'user'")).toBe(1);
    });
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
