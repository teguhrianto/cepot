import type { BrandStore } from "../brand/store";
import type { BrandField, Pack } from "../packs/types";
import type { Copy } from "./copy";

/** The `settings` key that holds the in-progress onboarding state. */
export const ONBOARDING_KEY = "onboarding";

/** The `settings` keys written when onboarding completes. */
const TIMEZONE_KEY = "timezone";
const BRIEF_TIME_KEY = "brief_time";

export interface OnboardingState {
  step: number;
  answers: Partial<Record<BrandField, string>>;
}

/** Indonesian display labels for the seven narrative brand fields, in prompt order. */
export const BRAND_FIELD_LABELS: Record<BrandField, string> = {
  story: "Cerita",
  voice: "Gaya bicara",
  audience: "Audiens",
  offers: "Penawaran",
  pillars: "Pilar konten",
  wordsUse: "Kata yang dipakai",
  wordsAvoid: "Kata yang dihindari",
};

function isState(value: unknown): value is OnboardingState {
  if (typeof value !== "object" || value === null) return false;
  const state = value as Record<string, unknown>;
  if (typeof state.step !== "number" || !Number.isInteger(state.step) || state.step < 0) return false;
  if (typeof state.answers !== "object" || state.answers === null || Array.isArray(state.answers)) return false;
  return true;
}

/** The in-progress onboarding, stored as one JSON row in `settings`. */
export class OnboardingStore {
  constructor(private readonly sql: SqlStorage) {}

  get(): OnboardingState | null {
    const row = this.sql.exec<{ value: string }>("SELECT value FROM settings WHERE key = ?", ONBOARDING_KEY).toArray()[0];
    if (!row) return null;
    try {
      const parsed: unknown = JSON.parse(row.value);
      return isState(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  save(state: OnboardingState): void {
    this.sql.exec(
      "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      ONBOARDING_KEY,
      JSON.stringify(state),
    );
  }

  clear(): void {
    this.sql.exec("DELETE FROM settings WHERE key = ?", ONBOARDING_KEY);
  }
}

interface OnboardingCtx {
  pack: Pack;
  onboarding: OnboardingStore;
  copy: Copy;
}

interface AnswerCtx extends OnboardingCtx {
  brand: BrandStore;
  settings: SqlStorage;
  now: () => number;
}

function writeSetting(settings: SqlStorage, key: string, value: string): void {
  settings.exec(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
    key,
    value,
  );
}

/** Finish onboarding: save the brand, write the pack timezone/brief time, clear the state, and list the filled fields. */
function complete(ctx: AnswerCtx, answers: Partial<Record<BrandField, string>>): { html: string } {
  const { pack, onboarding, brand, settings, copy } = ctx;
  brand.update(answers);
  writeSetting(settings, TIMEZONE_KEY, pack.meta.timezone);
  writeSetting(settings, BRIEF_TIME_KEY, pack.meta.briefTime);
  onboarding.clear();
  const filled = pack.onboarding.questions
    .filter((q) => (answers[q.key] ?? "").trim() !== "")
    .map((q) => BRAND_FIELD_LABELS[q.key]);
  return { html: copy.onboardingDone(filled) };
}

/** Start onboarding at the first question. */
export function startOnboarding(ctx: OnboardingCtx): { html: string } {
  const { pack, onboarding, copy } = ctx;
  const total = pack.onboarding.questions.length;
  onboarding.save({ step: 0, answers: {} });
  const first = pack.onboarding.questions[0]!;
  return {
    html: [copy.onboardingIntro(pack.onboarding.intro), copy.onboardingQuestion(1, total, first.prompt)].join("\n\n"),
  };
}

/** Store the trimmed answer to the current question, advance, and return the next question or the done message. */
export function answerOnboarding(text: string, ctx: AnswerCtx): { html: string } {
  const { pack, onboarding } = ctx;
  const state = onboarding.get();
  if (!state) return { html: ctx.copy.nothingToSkip };
  const current = pack.onboarding.questions[state.step];
  const answers: Partial<Record<BrandField, string>> = { ...state.answers };
  if (current) answers[current.key] = text.trim();
  const next: OnboardingState = { step: state.step + 1, answers };
  if (next.step >= pack.onboarding.questions.length) return complete(ctx, answers);
  onboarding.save(next);
  const question = pack.onboarding.questions[next.step]!;
  return { html: ctx.copy.onboardingQuestion(next.step + 1, pack.onboarding.questions.length, question.prompt) };
}

/** Advance without storing an answer, returning the skipped notice and the next question (or the done message). */
export function skipOnboarding(ctx: OnboardingCtx): { html: string } {
  const { pack, onboarding, copy } = ctx;
  const state = onboarding.get();
  if (!state) return { html: copy.nothingToSkip };
  const total = pack.onboarding.questions.length;
  const next: OnboardingState = { step: state.step + 1, answers: state.answers };
  if (next.step >= total) {
    onboarding.clear();
    return { html: copy.onboardingDone([]) };
  }
  onboarding.save(next);
  const question = pack.onboarding.questions[next.step]!;
  return {
    html: [copy.onboardingSkipped(state.step + 1, total), copy.onboardingQuestion(next.step + 1, total, question.prompt)].join(
      "\n\n",
    ),
  };
}

/** Clear the state and return the cancelled message. */
export function cancelOnboarding(ctx: { onboarding: OnboardingStore; copy: Copy }): { html: string } {
  ctx.onboarding.clear();
  return { html: ctx.copy.onboardingCancelled };
}