import type { ModelMessage } from "ai";
import type { BrandStore } from "../brand/store";
import type { HistoryStore } from "../history/store";
import type { Language } from "../language";
import type { Memory, MemoryScope, MemoryStore } from "../memory/store";
import type { Pack } from "../packs/types";
import { buildSystemPrompt } from "../packs/prompt";

/** How many stored messages (after the summary) go into a turn's prompt. */
export const RECENT_MESSAGES = 10;
/** Cap on the memory lines in the system prompt: about 1,400 tokens at 3.5 chars/token. */
export const MEMORY_BLOCK_MAX_CHARS = 5000;

const ELLIPSIS = "…";

/** One memory per line (`#id text`); newlines in the text are flattened so a memory cannot fake a section. */
function memoryLine(m: Memory): string {
  return `#${m.id} ${m.text.replace(/\s+/g, " ").trim()}`;
}

/**
 * Join whole memory lines (newline-separated) while they fit under `max` chars, so the block never exceeds it.
 * A first line that alone exceeds the cap is truncated with an ellipsis rather than dropped.
 */
function capLines(lines: string[], max: number): string {
  const out: string[] = [];
  let length = 0;
  for (const line of lines) {
    const added = (out.length > 0 ? 1 : 0) + line.length;
    if (length + added > max) {
      if (out.length === 0) out.push(line.slice(0, max - ELLIPSIS.length) + ELLIPSIS);
      break;
    }
    out.push(line);
    length += added;
  }
  return out.join("\n");
}

/**
 * Build the prompt for one model step: system (persona, memories, summary) and messages (recent history,
 * then the new user text as the final user message).
 *
 * The current user text comes from `userText`, never from history. If the caller already stored it, it is
 * the newest stored message: a trailing user message equal to `userText` is dropped so it is not sent twice.
 * With `excludeUpdateId`, the user message stored for that update is dropped wherever it sits instead.
 * One extra message is fetched so the history still has RECENT_MESSAGES after that drop.
 * The returned messages always start with a user message and end with exactly one, `userText`.
 */
export function buildContext(
  input: {
    chatId: number;
    fromId: number;
    userText: string;
    today: string;
    language: Language;
    excludeUpdateId?: number;
  },
  stores: {
    memory: MemoryStore;
    history: HistoryStore;
    brand: BrandStore;
    pack: Pack;
    language: Language;
  },
): { system: string; messages: ModelMessage[] } {
  const { chatId, fromId, userText, today, language, excludeUpdateId } = input;
  const scopes: MemoryScope[] = ["workspace", `user:${fromId}`];

  const seen = new Set<number>();
  const lines: string[] = [];
  for (const m of [...stores.memory.search(userText, scopes), ...stores.memory.recentPreferences(scopes)]) {
    if (seen.has(m.id)) continue;
    seen.add(m.id);
    lines.push(memoryLine(m));
  }

  const summary = stores.history.summary(chatId);
  const sections = [buildSystemPrompt({ pack: stores.pack, brand: stores.brand.get(), today, language })];
  if (lines.length > 0) sections.push(`Fakta yang diingat:\n${capLines(lines, MEMORY_BLOCK_MAX_CHARS)}`);
  if (summary) sections.push(`Ringkasan percakapan sebelumnya:\n${summary.text}`);

  const stored = stores.history.recent(chatId, RECENT_MESSAGES + 1, summary?.throughId ?? 0);
  if (excludeUpdateId !== undefined) {
    // The current update's own message may sit anywhere (a burst stores later messages first).
    for (let i = stored.length - 1; i >= 0; i--) {
      if (stored[i]!.role === "user" && stored[i]!.updateId === excludeUpdateId) stored.splice(i, 1);
    }
  } else {
    const last = stored.at(-1);
    if (last && last.role === "user" && last.text === userText) stored.pop();
  }

  // Providers such as Anthropic reject a conversation that opens with an assistant turn, so drop leading
  // assistant messages (a summary cut or the window edge can leave one). Adjacent same-role history
  // messages (an unreplied user turn) are merged. The new user text is appended last and never merged.
  const history: { role: "user" | "assistant"; content: string }[] = [];
  for (const m of stored.slice(-RECENT_MESSAGES)) {
    const prev = history.at(-1);
    if (prev && prev.role === m.role) prev.content += `\n${m.text}`;
    else if (prev || m.role === "user") history.push({ role: m.role, content: m.text });
  }
  const messages: ModelMessage[] = [...history, { role: "user", content: userText }];

  return { system: sections.join("\n\n"), messages };
}
