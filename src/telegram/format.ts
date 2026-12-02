export const TELEGRAM_MAX_MESSAGE = 4096;

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Strips tags and unescapes entities, for Telegram's plain-text fallback. */
export function htmlToPlain(html: string): string {
  return html.replace(/<[^>]*>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

const SEPARATORS = ["\n\n", "\n", " "];
const MAX_ENTITY_LENGTH = 8; // e.g. "&amp;" or "&#12345;"

/** If `cut` would end a chunk inside an HTML tag, move it back to the tag's `<`. */
function outsideTag(text: string, cut: number): number {
  const lastOpen = text.lastIndexOf("<", cut - 1);
  const lastClose = text.lastIndexOf(">", cut - 1);
  return lastOpen > lastClose && lastOpen > 0 ? lastOpen : cut;
}

/** Moves a hard cut back so it doesn't split a tag, an entity like `&lt;`, or a surrogate pair. */
function safeHardCut(text: string, cut: number): number {
  let at = outsideTag(text, cut);
  const amp = text.lastIndexOf("&", at - 1);
  if (amp > 0 && at - amp < MAX_ENTITY_LENGTH && text.lastIndexOf(";", at - 1) < amp) at = amp;
  const code = text.charCodeAt(at - 1);
  if (code >= 0xd800 && code <= 0xdbff) at -= 1;
  return at;
}

/**
 * Splits text into Telegram-sized chunks, preferring paragraph, line and word breaks that fill at
 * least half a chunk. The separator at a break is dropped; a hard split keeps every character.
 * Whitespace-only chunks are dropped (Telegram rejects empty messages).
 */
export function splitMessage(text: string, max = TELEGRAM_MAX_MESSAGE): string[] {
  const chunks: string[] = [];
  const minFill = Math.floor(max / 2);
  let rest = text;
  while (rest.length > max) {
    let cut = -1;
    let skip = 0;
    for (const sep of SEPARATORS) {
      const at = rest.lastIndexOf(sep, max);
      if (at >= minFill && outsideTag(rest, at) === at) {
        cut = at;
        skip = sep.length;
        break;
      }
    }
    if (cut === -1) {
      cut = safeHardCut(rest, max);
      skip = 0;
    }
    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut + skip);
  }
  chunks.push(rest);
  return chunks.filter((chunk) => chunk.trim() !== "");
}
