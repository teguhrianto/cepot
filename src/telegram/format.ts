export const TELEGRAM_MAX_MESSAGE = 4096;

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Strips tags and unescapes entities, for Telegram's plain-text fallback. */
export function htmlToPlain(html: string): string {
  return html.replace(/<[^>]*>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

const SEPARATORS = ["\n\n", "\n", " "];

/** If `cut` would end a chunk inside an HTML tag, move it back to the tag's `<`. */
function outsideTag(text: string, cut: number): number {
  const lastOpen = text.lastIndexOf("<", cut - 1);
  const lastClose = text.lastIndexOf(">", cut - 1);
  return lastOpen > lastClose && lastOpen > 0 ? lastOpen : cut;
}

/**
 * Splits text into Telegram-sized chunks, preferring paragraph, line and word breaks.
 * The separator at a break is dropped; a hard split keeps every character.
 */
export function splitMessage(text: string, max = TELEGRAM_MAX_MESSAGE): string[] {
  const chunks: string[] = [];
  let rest = text;
  while (rest.length > max) {
    let cut = -1;
    let skip = 0;
    for (const sep of SEPARATORS) {
      const at = rest.lastIndexOf(sep, max);
      if (at > 0 && outsideTag(rest, at) === at) {
        cut = at;
        skip = sep.length;
        break;
      }
    }
    if (cut === -1) {
      cut = outsideTag(rest, max);
      skip = 0;
    }
    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut + skip);
  }
  chunks.push(rest);
  return chunks;
}
