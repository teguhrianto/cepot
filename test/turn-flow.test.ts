import { env } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, it, expect, vi } from "vitest";
import { DEFER_SECONDS, type CepotAgent, type ContinuePayload } from "../src/agent/cepot-agent";
import { currentRoleModels } from "../src/agent/commands";
import { COPY } from "../src/agent/copy";
import { createDeps } from "../src/agent/deps";
import { InteractionStore } from "../src/agent/interactions";
import { TURN_START_RESERVE } from "../src/agent/runner";
import { parseConfig } from "../src/config";
import { MemoryStore } from "../src/memory/store";
import { AllModelsFailedError } from "../src/models/errors";
import { DEFAULT_ROLE_MODELS, formatModelSpec, parseModelSpec } from "../src/models/specs";
import { BudgetExhaustedError, SubrequestBudget } from "../src/runtime/budget";
import { TelegramApiError } from "../src/telegram/client";
import {
  count,
  fakeTelegram,
  NOW,
  OWNER,
  received,
  repliedAt,
  sleep,
  spending,
  textUpdate,
  useFakes,
  type Sent,
} from "./helpers/agent";
import { lastUserText, promptModel, scriptedModel } from "./helpers/fake-model";

let n = 0;
const stub = () => env.CEPOT.getByName(`turn-flow-test-${n++}`);

const CONFIG = parseConfig(env as unknown as Record<string, unknown>);
const QUOTA = () => new Error("4006: you have used up your daily free allocation of 10,000 neurons");
const BUSY = () => new Error("Rate limit exceeded");
const CODE = /\(kode: ([0-9a-z]{6})\)$/;

/** Answers every turn in two steps: a search_memory call, then "Jawaban untuk <the user's text>". */
const twoStepModel = () =>
  promptModel((prompt) =>
    prompt.at(-1)?.role === "tool"
      ? { text: `Jawaban untuk ${lastUserText(prompt)}` }
      : { toolCalls: [{ name: "search_memory", input: { query: lastUserText(prompt) } }] },
  );

const continuation = (agent: CepotAgent) =>
  agent.getSchedules<ContinuePayload>().find((s) => s.callback === "continueTurn")?.payload;

describe("turns", () => {
  it("replies with the model's Markdown rendered as Telegram HTML, storing the Markdown as text", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
      const markdown = "Halo **Bu Ani**, paket _Plus_ masih ada.";
      const html = "Halo <b>Bu Ani</b>, paket <i>Plus</i> masih ada.";
      const { sent, calls } = useFakes(agent, state, { model: [{ text: markdown }] });
      received(state, 1);
      await agent.handleTurn(textUpdate(1, "paket plus ada?"));

      expect(sent).toEqual<Sent[]>([{ chatId: OWNER, html }]);
      expect(calls()).toBe(1);
      const rows = state.storage.sql
        .exec<{ role: string; text: string; html: string | null }>("SELECT role, text, html FROM messages ORDER BY id")
        .toArray();
      expect(rows).toEqual([
        { role: "user", text: "paket plus ada?", html: null },
        { role: "assistant", text: markdown, html },
      ]);
      expect(repliedAt(state, 1)).toBe(NOW);
    });
  });

  it("dates the system prompt in WIB (UTC+7)", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
      const { model } = useFakes(agent, state, { model: [{ text: "Halo!" }] });
      agent.deps!.now = () => Date.UTC(2026, 11, 3, 20, 0, 0); // 03:00 on 4 December in WIB
      received(state, 1);
      await agent.handleTurn(textUpdate(1));
      expect(JSON.stringify(model.doGenerateCalls[0]!.prompt[0])).toContain("2026-12-04");
    });
  });

  it("answers a command without any model call and stores nothing", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
      const { sent, calls } = useFakes(agent, state);
      received(state, 1);
      await agent.handleTurn(textUpdate(1, "/help"));
      expect(sent).toEqual<Sent[]>([{ chatId: OWNER, html: COPY.help }]);
      expect(calls()).toBe(0);
      expect(count(state, "SELECT COUNT(*) AS n FROM messages")).toBe(0);
      expect(repliedAt(state, 1)).toBe(NOW);
      await agent.handleTurn(textUpdate(1, "/help"));
      expect(sent).toHaveLength(1);
    });
  });

  it("sends a command's approval with Ya/Batal buttons tied to a new interaction", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
      const { sent, calls } = useFakes(agent, state);
      const interactions = new InteractionStore(state.storage.sql, () => NOW);
      const m = new MemoryStore(state.storage.sql, () => NOW).remember("workspace", "fact", "harga lama");

      received(state, 1);
      await agent.handleTurn(textUpdate(1, `/forget ${m.id}`));
      const forget = interactions.get(1)!;
      expect(forget).toMatchObject({
        kind: "approval",
        chatId: OWNER,
        fromId: OWNER,
        runUpdateId: null,
        payload: { tool: "forget", input: { id: m.id }, memoryText: "harga lama" },
        messageId: 1001,
      });
      expect(sent[0]).toEqual<Sent>({
        chatId: OWNER,
        html: COPY.confirmForget(m.id, "harga lama"),
        buttons: [
          [
            { text: COPY.approveForget, data: `ap:${forget.id}:y` },
            { text: COPY.cancel, data: `ap:${forget.id}:n` },
          ],
        ],
      });

      received(state, 2);
      await agent.handleTurn(textUpdate(2, "/reset"));
      const reset = interactions.get(2)!;
      expect(reset).toMatchObject({ payload: { action: "reset_chat" }, messageId: 1002 });
      expect(sent[1]!.buttons).toEqual([
        [
          { text: COPY.approveReset, data: `ap:${reset.id}:y` },
          { text: COPY.cancel, data: `ap:${reset.id}:n` },
        ],
      ]);
      // The /reset message superseded the /forget approval that was still open.
      expect(interactions.get(forget.id)?.resolution).toBe("superseded");
      expect(calls()).toBe(0);
      expect(repliedAt(state, 2)).toBe(NOW);
    });
  });

  it("a new message supersedes the chat's open question and gets a normal turn (Review Focus 1)", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
      const { sent } = useFakes(agent, state, { model: [{ text: "Siap." }] });
      const interactions = new InteractionStore(state.storage.sql, () => NOW);
      const question = {
        kind: "question" as const,
        chatId: OWNER,
        fromId: OWNER,
        runUpdateId: 99,
        toolCallId: "call-1-1",
        payload: { tool: "ask_user", input: { question: "Format?", options: ["a", "b"] } },
      };
      const open = interactions.create(question);
      const elsewhere = interactions.create({ ...question, chatId: 555, fromId: 555 });
      received(state, 1);
      await agent.handleTurn(textUpdate(1, "lupakan, yang lain saja"));
      expect(interactions.get(open.id)?.resolution).toBe("superseded");
      expect(interactions.get(elsewhere.id)?.resolvedAt).toBeNull();
      expect(sent.map((s) => s.html)).toEqual(["Siap."]);
    });
  });

  it("/model takes effect on the next turn without a redeploy", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
      const asked: string[] = [];
      const { sent } = useFakes(agent, state, {
        model: [{ text: "satu" }, { text: "dua" }],
        roles: () => currentRoleModels(state.storage.sql, CONFIG),
        onModel: (spec) => asked.push(formatModelSpec(spec)),
      });
      received(state, 1);
      await agent.handleTurn(textUpdate(1, "halo"));
      expect(asked).toEqual([formatModelSpec(DEFAULT_ROLE_MODELS.chat[0]!)]);

      received(state, 2);
      await agent.handleTurn(textUpdate(2, "/model chat workers-ai/@cf/second"));
      expect(sent.at(-1)!.html).toBe(COPY.modelSaved("chat", ["workers-ai/@cf/second"]));

      received(state, 3);
      await agent.handleTurn(textUpdate(3, "halo lagi"));
      expect(asked).toEqual([formatModelSpec(DEFAULT_ROLE_MODELS.chat[0]!), "workers-ai/@cf/second"]);
      expect(sent.map((s) => s.html)).toEqual(["satu", COPY.modelSaved("chat", ["workers-ai/@cf/second"]), "dua"]);
    });
  });
});

describe("failures (Review Focus 3)", () => {
  it("every model out of quota: one quotaExhausted message with a code, the update is replied, and nothing retries", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
      const a = parseModelSpec("workers-ai/@cf/a");
      const b = parseModelSpec("openrouter/b:free");
      const models = new Map<string, ReturnType<typeof scriptedModel>>([
        ["workers-ai/@cf/a", scriptedModel([QUOTA()])],
        ["openrouter/b:free", scriptedModel([QUOTA()])],
      ]);
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      const tg = fakeTelegram();
      useFakes(agent, state, {
        telegram: tg,
        roles: { chat: [a, b], writing: [a, b], background: [a, b] },
        factory: (spec) => models.get(formatModelSpec(spec))!,
      });

      received(state, 1);
      await agent.handleTurn(textUpdate(1));
      expect(tg.sent).toHaveLength(1);
      const code = CODE.exec(tg.sent[0]!.html)?.[1];
      expect(code).toBeDefined();
      expect(tg.sent[0]!.html).toBe(COPY.quotaExhausted(code!));
      expect(repliedAt(state, 1)).toBe(NOW);
      expect(count(state, "SELECT COUNT(*) AS n FROM turn_runs WHERE update_id = 1 AND status = 'failed' AND error_code = ?", code!)).toBe(1);
      // The code is logged, so the person can quote it.
      expect(errors.mock.calls.flat().join(" ")).toContain(code!);

      // A queue retry or a stray continuation sends nothing more and calls no model.
      await agent.handleTurn(textUpdate(1));
      await agent.continueTurn({ updateId: 1, chatId: OWNER, fromId: OWNER, text: "halo" });
      expect(tg.sent).toHaveLength(1);
      expect([...models.values()].map((m) => m.doGenerateCalls.length)).toEqual([1, 1]);
      errors.mockRestore();
    });
  });

  it("models only busy: one modelsBusy message with a code", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      const { sent } = useFakes(agent, state, { model: [BUSY()] });
      received(state, 1);
      await agent.handleTurn(textUpdate(1));
      expect(sent).toHaveLength(1);
      const code = CODE.exec(sent[0]!.html)?.[1];
      expect(sent[0]!.html).toBe(COPY.modelsBusy(code!));
      expect(repliedAt(state, 1)).toBe(NOW);
      errors.mockRestore();
    });
  });
});

describe("after a reply", () => {
  it("appends the OpenRouter quota warning once, when today's OpenRouter calls reach 80% of the cap", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
      const { sent } = useFakes(agent, state, { model: [{ text: "Satu." }, { text: "Dua." }] });
      const day = new Date(NOW).toISOString().slice(0, 10);
      const calls = Math.ceil((CONFIG.openRouterDailyCap * 4) / 5);
      state.storage.sql.exec("INSERT INTO usage_daily (day, provider, calls) VALUES (?, 'openrouter', ?)", day, calls);

      received(state, 1);
      await agent.handleTurn(textUpdate(1));
      received(state, 2);
      await agent.handleTurn(textUpdate(2));
      expect(sent.map((s) => s.html)).toEqual([`Satu.\n\n${COPY.quotaWarning}`, "Dua."]);
      // The warning is in the sent HTML only; the model's history keeps its own text.
      const first = state.storage.sql
        .exec<{ text: string; html: string }>("SELECT text, html FROM messages WHERE update_id = 1 AND role = 'assistant'")
        .one();
      expect(first).toEqual({ text: "Satu.", html: `Satu.\n\n${COPY.quotaWarning}` });
    });
  });

  it("queues the rolling summary once a chat has more than 30 unsummarized messages", async () => {
    const s = stub();
    const summarized: number[] = [];
    await runInDurableObject(s, async (agent: CepotAgent, state) => {
      useFakes(agent, state, { model: [{ text: "a" }, { text: "b" }] });
      agent.summarize = async (p) => {
        summarized.push(p.chatId);
      };
      const sql = state.storage.sql;
      for (let i = 0; i < 28; i++) {
        sql.exec("INSERT INTO messages (chat_id, role, text, created_at) VALUES (?, ?, ?, ?)", OWNER, i % 2 ? "assistant" : "user", `m${i}`, NOW);
      }
      received(state, 1);
      await agent.handleTurn(textUpdate(1)); // 30 messages: not yet
      expect(await agent.getQueue(`summarize:${OWNER}`)).toBeUndefined();
      received(state, 2);
      await agent.handleTurn(textUpdate(2)); // 32 messages
    });
    for (let i = 0; i < 5 && summarized.length === 0; i++) {
      await runDurableObjectAlarm(s);
      await sleep(50);
    }
    expect(summarized).toEqual([OWNER]);
  });
});

describe("deferral and continuation", () => {
  it("defers a turn the budget can't start: stores the message, schedules continueTurn, then continues it", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
      const { sent, calls } = useFakes(agent, state, { model: [{ text: "Akhirnya." }] });
      agent.budget.take(agent.budget.remaining() - (TURN_START_RESERVE - 1));
      received(state, 1);
      await agent.handleTurn(textUpdate(1, "pesan tertunda"));

      expect(sent).toEqual([]);
      expect(calls()).toBe(0);
      expect(count(state, "SELECT COUNT(*) AS n FROM messages WHERE update_id = 1 AND role = 'user'")).toBe(1);
      expect(repliedAt(state, 1)).toBeNull();
      const schedule = agent.getSchedules<ContinuePayload>().find((x) => x.callback === "continueTurn")!;
      expect(schedule.payload).toEqual({ updateId: 1, chatId: OWNER, fromId: OWNER, text: "pesan tertunda" });
      expect(schedule).toMatchObject({ type: "delayed", delayInSeconds: DEFER_SECONDS });

      agent.budget.reset(); // the continuation runs in a fresh invocation
      await agent.continueTurn(schedule.payload);
      expect(sent.map((x) => x.html)).toEqual(["Akhirnya."]);
      expect(repliedAt(state, 1)).toBe(NOW);
      expect(count(state, "SELECT COUNT(*) AS n FROM messages WHERE update_id = 1 AND role = 'user'")).toBe(1);
    });
  });

  it("continues a run the runner deferred mid-turn from its saved steps", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
      // Step 1 leaves less than a step's reserve, so the runner defers before step 2.
      const model = spending(agent, 39, twoStepModel());
      const { sent, calls } = useFakes(agent, state, { model });
      received(state, 1);
      await agent.handleTurn(textUpdate(1, "cari harga"));
      expect(calls()).toBe(1);
      expect(sent).toEqual([]);
      const payload = continuation(agent)!;
      expect(payload).toEqual({ updateId: 1, chatId: OWNER, fromId: OWNER });

      agent.budget.reset();
      await agent.continueTurn(payload);
      expect(calls()).toBe(2);
      expect(sent.map((x) => x.html)).toEqual(["Jawaban untuk cari harga"]);
      expect(repliedAt(state, 1)).toBe(NOW);
    });
  });

  it("when the budget runs out while sending the reply, finishes the send in a fresh invocation", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
      // Each Telegram send spends a subrequest, as the counting fetch does; the model step spends the rest.
      const tg = fakeTelegram({ beforeSend: () => agent.budget.take(1) });
      const model = spending(agent, () => agent.budget.remaining(), scriptedModel([{ text: "Hampir." }]));
      const { sent, calls } = useFakes(agent, state, { model, telegram: tg });
      received(state, 1);
      await agent.handleTurn(textUpdate(1));
      expect(sent).toEqual([]);
      expect(repliedAt(state, 1)).toBeNull();
      const payload = continuation(agent)!;
      expect(payload).toMatchObject({ updateId: 1 });

      agent.budget.reset();
      await agent.continueTurn(payload);
      expect(sent.map((x) => x.html)).toEqual(["Hampir."]);
      expect(calls()).toBe(1);
      expect(repliedAt(state, 1)).toBe(NOW);
    });
  });

  it("two continuations of the same update at once still give exactly one reply", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
      const { sent, calls } = useFakes(agent, state, { model: twoStepModel() });
      agent.budget.take(agent.budget.remaining());
      received(state, 1);
      await agent.handleTurn(textUpdate(1, "dobel"));
      const payload = continuation(agent)!;

      agent.budget.reset();
      await Promise.all([agent.continueTurn(payload), agent.continueTurn(payload), agent.handleTurn(textUpdate(1, "dobel"))]);
      await agent.continueTurn(payload);
      expect(sent.map((x) => x.html)).toEqual(["Jawaban untuk dobel"]);
      expect(calls()).toBe(2);
    });
  });

  it("a burst of 3 turns that outruns one invocation's budget: every turn gets exactly one reply (Review Focus 2)", async () => {
    const s = stub();
    const updates = [101, 102, 103].map((id) => textUpdate(id, `pesan ${id}`));
    const continued: number[] = [];
    let sent: Sent[] = [];
    let modelCalls = () => 0;
    await runInDurableObject(s, async (agent: CepotAgent, state) => {
      // Each model step spends 15 of the 45 subrequests: a 2-step turn uses 30, so the next turn in
      // the same invocation runs out mid-turn, and the one after can't start.
      const fakes = useFakes(agent, state, { model: spending(agent, 15, twoStepModel()) });
      sent = fakes.sent;
      modelCalls = fakes.calls;
      const continueTurn = agent.continueTurn.bind(agent);
      agent.continueTurn = async (p) => {
        continued.push(p.updateId);
        return continueTurn(p);
      };
      // Queued in one synchronous block, so the first alarm finds all three due.
      await Promise.all(updates.map((u) => agent.receiveUpdate(u)));
    });

    const repliesTo = (id: number) => sent.filter((m) => m.html === `Jawaban untuk pesan ${id}`).length;
    const allReplied = () => updates.every((u) => repliesTo(u.updateId) > 0);

    // Alarms also fire on their own here. Wait for the first one to defer work before driving more,
    // so test-driven alarms never overlap it (each alarm resets the budget).
    let deferred = false;
    for (let i = 0; i < 40 && !deferred; i++) {
      await sleep(25);
      deferred = await runInDurableObject(s, (agent: CepotAgent) => continuation(agent) !== undefined || continued.length > 0);
    }
    expect(deferred).toBe(true);

    for (let i = 0; i < 5 && !allReplied(); i++) {
      await sleep(DEFER_SECONDS * 1000 + 100);
      await runDurableObjectAlarm(s);
    }
    expect(updates.map((u) => repliesTo(u.updateId))).toEqual([1, 1, 1]);
    expect(sent).toHaveLength(3);
    expect(continued.length).toBeGreaterThan(0);
    expect(modelCalls()).toBe(6); // 2 steps per turn: no step ran twice
    await runInDurableObject(s, (_agent: CepotAgent, state) => {
      for (const u of updates) expect(repliedAt(state, u.updateId)).toBe(NOW);
    });
  }, 20_000);
});

describe("overlapping dispatch (exclusive guard)", () => {
  /** Holds the model's first call until `release()`, so a second dispatch can arrive mid-turn. */
  function gated(agent: CepotAgent, model: ReturnType<typeof scriptedModel>) {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const inner = model.doGenerate;
    model.doGenerate = async (o) => {
      await gate;
      return inner(o);
    };
    return { release };
  }
  const followUps = (agent: CepotAgent) => agent.getSchedules<ContinuePayload>().filter((x) => x.callback === "continueTurn");

  it("a skipped overlapping dispatch leaves a scheduled follow-up carrying the text", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
      const model = scriptedModel([{ text: "Selesai." }]);
      const g = gated(agent, model);
      const { sent } = useFakes(agent, state, { model });
      received(state, 1);
      const first = agent.handleTurn(textUpdate(1, "halo"));
      await sleep(20);
      await agent.handleTurn(textUpdate(1, "halo")); // overlaps: skipped
      expect(followUps(agent).map((x) => x.payload)).toEqual([{ updateId: 1, chatId: OWNER, fromId: OWNER, text: "halo" }]);
      expect(followUps(agent)[0]).toMatchObject({ type: "delayed", delayInSeconds: DEFER_SECONDS });
      g.release();
      await first;
      expect(sent).toHaveLength(1);
      // The follow-up after a completed reply sends nothing and schedules nothing more.
      await agent.continueTurn(followUps(agent)[0]!.payload!);
      expect(sent).toHaveLength(1);
      expect(followUps(agent)).toHaveLength(1);
    });
  });

  it("when the first run fails transiently after the skip, the follow-up delivers exactly one reply", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
      const model = scriptedModel([{ text: "Selesai." }]);
      const g = gated(agent, model);
      const { sent, calls } = useFakes(agent, state, { model, telegram: fakeTelegram({ fail: [1] }) });
      received(state, 1);
      const first = agent.handleTurn(textUpdate(1, "halo")).catch((e) => e);
      await sleep(20);
      await agent.continueTurn({ updateId: 1, chatId: OWNER, fromId: OWNER, text: "halo" }); // overlaps: skipped
      g.release();
      expect(await first).toBeInstanceOf(TelegramApiError);
      expect(sent).toHaveLength(0);
      expect(repliedAt(state, 1)).toBeNull();
      const [followUp] = followUps(agent);
      expect(followUp).toBeDefined();
      await agent.continueTurn(followUp!.payload!);
      expect(sent.map((x) => x.html)).toEqual(["Selesai."]);
      expect(calls()).toBe(1);
      expect(repliedAt(state, 1)).toBe(NOW);
    });
  });

  it("an unsupported message skipped as busy is followed up with handleTurn", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const tg = fakeTelegram();
      const send = tg.telegram.sendMessage;
      tg.telegram.sendMessage = async (...a) => {
        await gate;
        return send(...a);
      };
      useFakes(agent, state, { telegram: tg });
      received(state, 1);
      const update = { kind: "unsupported", updateId: 1, chatId: OWNER, fromId: OWNER } as unknown as Parameters<CepotAgent["handleTurn"]>[0];
      const first = agent.handleTurn(update);
      await sleep(20);
      await agent.handleTurn(update);
      expect(agent.getSchedules().filter((x) => x.callback === "handleTurn")).toHaveLength(1);
      release();
      await first;
      expect(tg.sent).toHaveLength(1);
    });
  });

  it("a continuation with neither text nor a saved run throws instead of dropping the update", async () => {
    await runInDurableObject(stub(), async (agent: CepotAgent, state) => {
      useFakes(agent, state);
      received(state, 1);
      await expect(agent.continueTurn({ updateId: 1, chatId: OWNER, fromId: OWNER })).rejects.toThrow(/no turn run/);
    });
  });
});

describe("createDeps", () => {
  it("builds a router that reads /model from settings on every call", async () => {
    await runInDurableObject(stub(), async (_agent: CepotAgent, state) => {
      const sql = state.storage.sql;
      const deps = createDeps(env, new SubrequestBudget(), sql);
      const firstTried = async () => {
        // The test env has no provider keys and no AI binding, so every model fails before any request.
        const err = await deps.router
          .generate("chat", { system: "s", messages: [{ role: "user", content: "halo" }] })
          .catch((e: unknown) => e);
        expect(err).toBeInstanceOf(AllModelsFailedError);
        return formatModelSpec((err as AllModelsFailedError).failures[0]!.spec);
      };
      expect(await firstTried()).toBe(formatModelSpec(DEFAULT_ROLE_MODELS.chat[0]!));
      sql.exec("INSERT INTO settings (key, value) VALUES ('models', ?)", JSON.stringify({ chat: ["openrouter/x:free"] }));
      expect(await firstTried()).toBe("openrouter/x:free");
    });
  });

  it("counts Telegram requests against the invocation's budget", async () => {
    await runInDurableObject(stub(), async (_agent: CepotAgent, state) => {
      const budget = new SubrequestBudget();
      budget.take(budget.remaining());
      const deps = createDeps(env, budget, state.storage.sql);
      await expect(deps.telegram.sendMessage(OWNER, "x")).rejects.toBeInstanceOf(BudgetExhaustedError);
    });
  });
});
