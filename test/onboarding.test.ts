import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, it, expect } from "vitest";
import type { CepotAgent } from "../src/agent/cepot-agent";
import { COPY } from "../src/agent/copy";
import {
  answerOnboarding,
  cancelOnboarding,
  OnboardingStore,
  skipOnboarding,
  startOnboarding,
} from "../src/agent/onboarding";
import { BrandStore } from "../src/brand/store";
import { loadPack } from "../src/packs/registry";

let n = 0;
const stub = () => env.CEPOT.getByName(`onboarding-test-${n++}`);
const NOW = Date.UTC(2026, 11, 3, 10, 0, 0);
const pack = loadPack("general");

interface Harness {
  onboarding: OnboardingStore;
  brand: BrandStore;
  sql: SqlStorage;
}

function withStore(fn: (h: Harness) => void): Promise<void> {
  return runInDurableObject(stub(), async (_agent: CepotAgent, state) => {
    const sql = state.storage.sql;
    fn({ onboarding: new OnboardingStore(sql), brand: new BrandStore(sql, () => NOW), sql });
  });
}

const answerCtx = (h: Harness) => ({
  pack,
  onboarding: h.onboarding,
  brand: h.brand,
  settings: h.sql,
  now: () => NOW,
  copy: COPY,
});

const setting = (h: Harness, key: string) =>
  h.sql.exec<{ value: string }>("SELECT value FROM settings WHERE key = ?", key).toArray()[0]?.value ?? null;

describe("OnboardingStore", () => {
  it("starts with no state", () =>
    withStore((h) => {
      expect(h.onboarding.get()).toBeNull();
    }));

  it("round-trips a saved state and clears it", () =>
    withStore((h) => {
      h.onboarding.save({ step: 2, answers: { story: "S" } });
      expect(h.onboarding.get()).toEqual({ step: 2, answers: { story: "S" } });
      h.onboarding.clear();
      expect(h.onboarding.get()).toBeNull();
    }));

  it("treats a corrupt row as no state", () =>
    withStore((h) => {
      h.sql.exec("INSERT INTO settings (key, value) VALUES ('onboarding', 'not json')");
      expect(h.onboarding.get()).toBeNull();
    }));
});

describe("startOnboarding", () => {
  it("saves step 0 and returns the intro and the first question", () =>
    withStore((h) => {
      const res = startOnboarding({ pack, onboarding: h.onboarding, copy: COPY });
      expect(h.onboarding.get()).toEqual({ step: 0, answers: {} });
      expect(res.html).toContain(pack.onboarding.intro);
      expect(res.html).toContain(pack.onboarding.questions[0]!.prompt);
      expect(res.html).toContain("/lewati");
      expect(res.html).toContain("/batal");
    }));

  it("replaces an old state when started again", () =>
    withStore((h) => {
      startOnboarding({ pack, onboarding: h.onboarding, copy: COPY });
      answerOnboarding("satu", answerCtx(h));
      startOnboarding({ pack, onboarding: h.onboarding, copy: COPY });
      expect(h.onboarding.get()).toEqual({ step: 0, answers: {} });
    }));
});

describe("answerOnboarding", () => {
  it("stores every answer, then writes the brand and the pack timezone/brief time", () =>
    withStore((h) => {
      startOnboarding({ pack, onboarding: h.onboarding, copy: COPY });
      for (const q of pack.onboarding.questions) answerOnboarding(`jawaban ${q.key}`, answerCtx(h));

      const profile = h.brand.get();
      for (const q of pack.onboarding.questions) expect(profile[q.key]).toBe(`jawaban ${q.key}`);
      expect(h.onboarding.get()).toBeNull();
      expect(setting(h, "timezone")).toBe(pack.meta.timezone);
      expect(setting(h, "brief_time")).toBe(pack.meta.briefTime);
    }));

  it("advances one question at a time", () =>
    withStore((h) => {
      startOnboarding({ pack, onboarding: h.onboarding, copy: COPY });
      const res = answerOnboarding("satu", answerCtx(h));
      expect(h.onboarding.get()?.step).toBe(1);
      expect(res.html).toContain(pack.onboarding.questions[1]!.prompt);
    }));

  it("lists the filled fields in the done message", () =>
    withStore((h) => {
      startOnboarding({ pack, onboarding: h.onboarding, copy: COPY });
      for (const q of pack.onboarding.questions.slice(0, -1)) answerOnboarding(`x ${q.key}`, answerCtx(h));
      const last = answerOnboarding("terakhir", answerCtx(h));
      expect(last.html).toContain("Cerita");
      expect(last.html).toContain("Kata yang dihindari");
      expect(h.onboarding.get()).toBeNull();
    }));
});

describe("skipOnboarding", () => {
  it("leaves the field empty and advances to the next question", () =>
    withStore((h) => {
      startOnboarding({ pack, onboarding: h.onboarding, copy: COPY });
      const first = pack.onboarding.questions[0]!;
      const res = skipOnboarding({ pack, onboarding: h.onboarding, copy: COPY });
      expect(h.onboarding.get()?.step).toBe(1);
      expect(res.html).toContain(pack.onboarding.questions[1]!.prompt);
      for (const q of pack.onboarding.questions.slice(1)) answerOnboarding(`x ${q.key}`, answerCtx(h));
      expect(h.brand.get()[first.key]).toBe("");
      expect(h.onboarding.get()).toBeNull();
    }));
});

describe("cancelOnboarding", () => {
  it("clears the state and returns the cancelled message", () =>
    withStore((h) => {
      startOnboarding({ pack, onboarding: h.onboarding, copy: COPY });
      const res = cancelOnboarding({ onboarding: h.onboarding, copy: COPY });
      expect(h.onboarding.get()).toBeNull();
      expect(res.html).toBe(COPY.onboardingCancelled);
    }));
});