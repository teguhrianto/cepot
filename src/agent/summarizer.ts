import type { HistoryStore } from "../history/store";
import type { ModelRouter } from "../models/router";

/** Fold older messages once the chat has more unsummarized messages than this. */
export const SUMMARY_TRIGGER = 30;
/** The newest messages that stay verbatim (the context builder shows them next to the summary). */
export const SUMMARY_KEEP = 10;
/** A runaway answer must not bloat every future prompt. */
export const SUMMARY_MAX_CHARS = 1200;
/** At most this many messages are folded in one run; the rest are folded by the next run. */
const FOLD_LIMIT = 100;
/** Each folded message is clipped to this many characters in the prompt. */
const MESSAGE_CLIP = 600;

const SYSTEM = "Kamu merangkum percakapan untuk dipakai sebagai ingatan jangka pendek. Hanya tulis ringkasannya.";
const INSTRUCTION = "Ringkas dalam bahasa Indonesia, maksimal 150 kata, simpan fakta penting";

/** Model output is untrusted: drop control characters (keeping newlines), trim, cap the length. */
export function cleanSummary(raw: string): string {
  // eslint-disable-next-line no-control-regex
  const stripped = raw.replace(/[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/g, "").trim();
  return stripped.length > SUMMARY_MAX_CHARS ? stripped.slice(0, SUMMARY_MAX_CHARS).trimEnd() : stripped;
}

/**
 * Folds every unsummarized message except the newest SUMMARY_KEEP into the chat's summary, using the
 * `background` model role. Returns "skipped" when there is nothing to fold or the model said nothing.
 *
 * @throws AllModelsFailedError / BudgetExhaustedError from the router; nothing is saved then.
 */
export async function summarizeChat(
  chatId: number,
  deps: { history: HistoryStore; router: ModelRouter; now: () => number },
): Promise<"done" | "skipped"> {
  const { history, router, now } = deps;
  if (history.unsummarizedCount(chatId) <= SUMMARY_TRIGGER) return "skipped";

  const existing = history.summary(chatId);
  const unsummarized = history.recent(chatId, FOLD_LIMIT + SUMMARY_KEEP, existing?.throughId ?? 0);
  const fold = unsummarized.slice(0, Math.max(0, unsummarized.length - SUMMARY_KEEP));
  const last = fold.at(-1);
  if (!last) return "skipped";

  const transcript = fold
    .map((m) => `${m.role === "user" ? "Pengguna" : "Cepot"}: ${m.text.slice(0, MESSAGE_CLIP)}`)
    .join("\n");
  const prompt = [
    existing ? `Ringkasan sebelumnya:\n${existing.text}` : "",
    `Pesan baru:\n${transcript}`,
    INSTRUCTION,
  ]
    .filter(Boolean)
    .join("\n\n");

  const { result } = await router.generate("background", { system: SYSTEM, messages: [{ role: "user", content: prompt }] });
  const text = cleanSummary(result.text);
  if (!text) return "skipped";
  history.saveSummary(chatId, text, last.id, now());
  return "done";
}
