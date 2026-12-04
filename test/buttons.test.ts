import { env } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, it, expect } from "vitest";
import type { CepotAgent } from "../src/agent/cepot-agent";
import { COPY } from "../src/agent/copy";
import { InteractionStore } from "../src/agent/interactions";
import { MemoryStore } from "../src/memory/store";
import { BudgetExhaustedError } from "../src/runtime/budget";
import { TelegramApiError } from "../src/telegram/client";
import type { ParsedUpdate } from "../src/telegram/types";
import { count, NOW, OWNER, received, textUpdate, useFakes } from "./helpers/agent";
import type { ScriptedStep } from "./helpers/fake-model";

let n = 0;
const stub = () => env.CEPOT.getByName(`buttons-test-${n++}`);
const HELPER = 222;

type Button = Extract<ParsedUpdate, { kind: "button" }>;
const press = (updateId: number, data: string, fromId = OWNER): Button => ({
  kind: "button",
  updateId,
  chatId: OWNER,
  chatType: "private",
  fromId,
  messageId: 1001,
  callbackQueryId: `cb-${updateId}`,
  data,
});

/** Records answers and edits on top of the fake Telegram; `editError` makes edits throw. */
function setup(agent: CepotAgent, state: DurableObjectState, model: ScriptedStep[]) {
  const h = useFakes(agent, state, { model });
  const answers: string[] = [];
  const edits: { messageId: number; html: string }[] = [];
  const editErrors: Error[] = [];
  const tg = agent.deps!.telegram;
  tg.answerCallbackQuery = async (id) => {
    answers.push(id);
  };
  tg.editMessageText = async (_chat, messageId, html) => {
    const err = editErrors.shift();
    if (err) throw err;
    edits.push({ messageId, html });
  };
  return { ...h, answers, edits, editErrors };
}

const ask = (options = ["a", "b"]): ScriptedStep => ({ toolCalls: [{ name: "ask_user", input: { question: "Format?", options } }] });
const forgetCall = (id: number): ScriptedStep => ({ toolCalls: [{ name: "forget", input: { id } }] });

describe("buttons", () => {
  it("approve: deletes the memory, edits the message and resumes to a reply", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
      const m = new MemoryStore(state.storage.sql, () => NOW).remember("workspace", "fact", "harga <lama>");
      const { sent, edits, answers } = setup(agent, state, [forgetCall(m.id), { text: "Sudah dihapus." }]);
      received(state, 1);
      await agent.handleTurn(textUpdate(1, "lupakan harga"));
      expect(sent).toHaveLength(1);
      received(state, 2);
      await agent.handleButton(press(2, "ap:1:y"));
      expect(answers).toEqual(["cb-2"]);
      expect(new MemoryStore(state.storage.sql, () => NOW).get(m.id)).toBeNull();
      expect(edits).toEqual([{ messageId: 1001, html: "✅ Dihapus: harga &lt;lama&gt;" }]);
      expect(sent.map((s) => s.html).at(-1)).toBe("Sudah dihapus.");
      expect(sent).toHaveLength(2);
    });
  });

  it("decline keeps the memory and resumes with a cancellation", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
      const m = new MemoryStore(state.storage.sql, () => NOW).remember("workspace", "fact", "harga");
      const { sent, edits, model } = setup(agent, state, [forgetCall(m.id), { text: "Baik, dibatalkan." }]);
      received(state, 1);
      await agent.handleTurn(textUpdate(1, "lupakan"));
      received(state, 2);
      await agent.handleButton(press(2, "ap:1:n"));
      expect(new MemoryStore(state.storage.sql, () => NOW).get(m.id)).not.toBeNull();
      expect(edits[0]!.html).toBe("Dibatalkan");
      expect(JSON.stringify(model.doGenerateCalls[1]!.prompt)).toContain("dibatalkan pengguna");
      expect(sent.at(-1)!.html).toBe("Baik, dibatalkan.");
    });
  });

  it("a question answer resumes with the option text from the stored payload", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
      const { sent, edits, model } = setup(agent, state, [ask(["PDF", "Word"]), { text: "Siap, Word." }]);
      received(state, 1);
      await agent.handleTurn(textUpdate(1, "buat dokumen"));
      received(state, 2);
      await agent.handleButton(press(2, "q:1:1"));
      expect(edits[0]!.html).toContain("Dipilih: <b>Word</b>");
      expect(JSON.stringify(model.doGenerateCalls[1]!.prompt)).toContain("Word");
      expect(sent.at(-1)!.html).toBe("Siap, Word.");
    });
  });

  it("a double tap runs the action once and sends one reply", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
      const m = new MemoryStore(state.storage.sql, () => NOW).remember("workspace", "fact", "x");
      const { sent, edits, answers } = setup(agent, state, [forgetCall(m.id), { text: "Selesai." }]);
      received(state, 1);
      await agent.handleTurn(textUpdate(1, "lupakan"));
      received(state, 2);
      received(state, 3);
      await agent.handleButton(press(2, "ap:1:y"));
      await agent.handleButton(press(3, "ap:1:y"));
      expect(answers).toEqual(["cb-2", "cb-3"]);
      expect(edits).toHaveLength(1);
      expect(sent.map((s) => s.html).filter((h) => h === "Selesai.")).toHaveLength(1);
      expect(sent).toHaveLength(2);
    });
  });

  it("a helper pressing the owner's interaction gets buttonNotYours and nothing changes", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
      const m = new MemoryStore(state.storage.sql, () => NOW).remember("workspace", "fact", "x");
      const { sent, edits, answers } = setup(agent, state, [forgetCall(m.id), { text: "ok" }]);
      received(state, 1);
      await agent.handleTurn(textUpdate(1, "lupakan"));
      received(state, 2);
      await agent.handleButton(press(2, "ap:1:y", HELPER));
      expect(answers).toEqual(["cb-2"]);
      expect(sent.at(-1)!.html).toBe(COPY.buttonNotYours);
      expect(edits).toEqual([]);
      expect(new MemoryStore(state.storage.sql, () => NOW).get(m.id)).not.toBeNull();
      expect(new InteractionStore(state.storage.sql, () => NOW).get(1)!.resolvedAt).toBeNull();
      // The owner can still answer.
      received(state, 3);
      await agent.handleButton(press(3, "ap:1:y"));
      expect(new MemoryStore(state.storage.sql, () => NOW).get(m.id)).toBeNull();
    });
  });

  it("an old button after a newer message superseded it is stale and does not resume (Review Focus 1)", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
      const { sent, edits, calls } = setup(agent, state, [ask(), { text: "Pesan baru dijawab." }, { text: "tidak dipanggil" }]);
      received(state, 1);
      await agent.handleTurn(textUpdate(1, "buat dokumen"));
      received(state, 2);
      await agent.handleTurn(textUpdate(2, "lupakan, yang lain"));
      const before = calls();
      received(state, 3);
      await agent.handleButton(press(3, "q:1:0"));
      expect(sent.at(-1)!.html).toBe(COPY.buttonStale);
      expect(edits).toEqual([]);
      expect(calls()).toBe(before);
    });
  });

  it("an interaction older than 24 hours, or an unknown one, is stale", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
      const { sent } = setup(agent, state, [ask(), { text: "x" }]);
      received(state, 1);
      await agent.handleTurn(textUpdate(1, "buat"));
      state.storage.sql.exec("UPDATE pending_interactions SET created_at = ?", NOW - 86_400_001);
      received(state, 2);
      await agent.handleButton(press(2, "q:1:0"));
      received(state, 3);
      await agent.handleButton(press(3, "ap:99:y"));
      expect(sent.slice(1).map((s) => s.html)).toEqual([COPY.buttonStale, COPY.buttonStale]);
    });
  });

  it("a tampered payload is treated as stale", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
      const { sent, edits } = setup(agent, state, [ask(), { text: "x" }]);
      received(state, 1);
      await agent.handleTurn(textUpdate(1, "buat"));
      state.storage.sql.exec("UPDATE pending_interactions SET payload_json = replace(payload_json, 'Format', 'Hacked')");
      received(state, 2);
      await agent.handleButton(press(2, "q:1:0"));
      expect(sent.at(-1)!.html).toBe(COPY.buttonStale);
      expect(edits).toEqual([]);
    });
  });

  it("a command's /forget approval deletes, and re-checks scope (Ruling G)", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
      const mem = new MemoryStore(state.storage.sql, () => NOW);
      const mine = mem.remember("workspace", "fact", "milik bersama");
      const { sent, edits } = setup(agent, state, []);
      received(state, 1);
      await agent.handleTurn(textUpdate(1, `/forget ${mine.id}`));
      received(state, 2);
      await agent.handleButton(press(2, "ap:1:y"));
      expect(mem.get(mine.id)).toBeNull();
      expect(edits[0]!.html).toBe("✅ Dihapus: milik bersama");
      expect(sent).toHaveLength(1);

      // The memory turned private to someone else after the approval was shown.
      const other = mem.remember("workspace", "fact", "rahasia");
      received(state, 3);
      await agent.handleTurn(textUpdate(3, `/forget ${other.id}`));
      state.storage.sql.exec("UPDATE memories SET scope = 'user:333' WHERE id = ?", other.id);
      received(state, 4);
      await agent.handleButton(press(4, "ap:2:y"));
      expect(edits[1]!.html).toBe(COPY.memoryNotFound(other.id));
      expect(mem.get(other.id)).not.toBeNull();
    });
  });

  it("a /reset approval clears only this chat's history", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
      const { edits } = setup(agent, state, []);
      const ins = (chat: number, uid: number) =>
        state.storage.sql.exec(
          "INSERT INTO messages (chat_id, role, text, html, update_id, created_at) VALUES (?, 'user', 'hi', NULL, ?, ?)",
          chat,
          uid,
          NOW,
        );
      ins(OWNER, 50);
      ins(555, 51);
      received(state, 1);
      await agent.handleTurn(textUpdate(1, "/reset"));
      received(state, 2);
      await agent.handleButton(press(2, "ap:1:y"));
      expect(count(state, "SELECT COUNT(*) AS n FROM messages WHERE chat_id = ?", OWNER)).toBe(0);
      expect(count(state, "SELECT COUNT(*) AS n FROM messages WHERE chat_id = 555")).toBe(1);
      expect(edits).toHaveLength(1);
    });
  });

  it("tolerates 'message is not modified' on the edit", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
      const { sent, editErrors } = setup(agent, state, [ask(), { text: "Lanjut." }]);
      editErrors.push(new TelegramApiError("editMessageText", 400, "Bad Request: message is not modified"));
      received(state, 1);
      await agent.handleTurn(textUpdate(1, "buat"));
      received(state, 2);
      await agent.handleButton(press(2, "q:1:0"));
      expect(sent.at(-1)!.html).toBe("Lanjut.");
    });
  });

  it("a 5xx or network failure on the cosmetic edit still resumes the run, sending the reply once", async () => {
    for (const status of [500, 0, 403]) {
      await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
        const { sent, editErrors } = setup(agent, state, [ask(), { text: "Lanjut." }]);
        editErrors.push(new TelegramApiError("editMessageText", status, "boom"));
        received(state, 1);
        await agent.handleTurn(textUpdate(1, "buat"));
        received(state, 2);
        await agent.handleButton(press(2, "q:1:0"));
        expect(sent.filter((s) => s.html === "Lanjut.")).toHaveLength(1);
        expect(agent.getSchedules().filter((x) => x.callback === "settlePress")).toHaveLength(0);
      });
    }
  });

  it("a 429 on the edit still defers the edit and the resume", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
      const { sent, editErrors } = setup(agent, state, [ask(), { text: "Lanjut." }]);
      editErrors.push(new TelegramApiError("editMessageText", 429, "Too Many Requests", 3));
      received(state, 1);
      await agent.handleTurn(textUpdate(1, "buat"));
      received(state, 2);
      await agent.handleButton(press(2, "q:1:0"));
      expect(sent.map((s) => s.html)).not.toContain("Lanjut.");
      expect(agent.getSchedules().filter((x) => x.callback === "settlePress")).toHaveLength(1);
    });
  });

  it("a budget refusal on the edit leaves a follow-up that finishes the edit and the resume", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
      const m = new MemoryStore(state.storage.sql, () => NOW).remember("workspace", "fact", "x");
      const { sent, edits, editErrors } = setup(agent, state, [forgetCall(m.id), { text: "Beres." }]);
      received(state, 1);
      await agent.handleTurn(textUpdate(1, "lupakan"));
      editErrors.push(new BudgetExhaustedError("test"));
      received(state, 2);
      await agent.handleButton(press(2, "ap:1:y"));
      // Resolved and deleted already, but edit and resume are waiting.
      expect(new MemoryStore(state.storage.sql, () => NOW).get(m.id)).toBeNull();
      expect(edits).toEqual([]);
      expect(sent).toHaveLength(1);
      const jobs = agent.getSchedules().filter((x) => x.callback === "settlePress");
      expect(jobs).toHaveLength(1);
      // The follow-up runs in a fresh invocation (the SDK calls the callback with the payload).
      await agent.settlePress(jobs[0]!.payload as never);
      expect(edits).toEqual([{ messageId: 1001, html: "✅ Dihapus: x" }]);
      expect(sent.at(-1)!.html).toBe("Beres.");
      // Running it again changes nothing.
      await agent.settlePress(jobs[0]!.payload as never);
      expect(sent).toHaveLength(2);
    });
  });

  it("records an owner's button press in processed_updates exactly once", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
      setup(agent, state, []);
      expect(await agent.receiveUpdate(press(7, "ap:1:y"))).toBe("queued");
      expect(await agent.receiveUpdate(press(7, "ap:1:y"))).toBe("duplicate");
      expect(count(state, "SELECT COUNT(*) AS n FROM processed_updates WHERE update_id = 7")).toBe(1);
    });
  });
});
