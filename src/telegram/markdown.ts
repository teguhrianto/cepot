import { escapeHtml } from "./format";

// Private-use characters mark stashed fragments (code spans, links) so later passes cannot touch them.
const OPEN = "";
const CLOSE = "";
const SENTINELS = "\\uE000-\\uE001";
const SENTINEL = new RegExp(`${OPEN}(\\d+)${CLOSE}`, "g");

const URL_CHAR = `[^\\s()"${SENTINELS}]`;
const LINK = new RegExp(`\\[([^\\]\\n]+)\\]\\((https://(?:${URL_CHAR}|\\(${URL_CHAR}*\\))+)\\)`, "gi");
const EMPHASIS = new RegExp(
  [
    "\\*\\*(?=\\S)(?<bs>[^\\n]+?)(?<=\\S)\\*\\*",
    "(?<!\\w)__(?=\\S)(?<bu>[^\\n]+?)(?<=\\S)__(?!\\w)",
    "(?<!\\*)\\*(?=[^\\s*])(?<is>[^*\\n]+?)(?<=[^\\s*])\\*(?!\\*)",
    "(?<![\\w_])_(?=[^\\s_])(?<iu>[^_\\n]+?)(?<=[^\\s_])_(?![\\w_])",
  ].join("|"),
  "g",
);

/** Bold and italic. Matches never overlap, so the tags nest properly. */
function emphasis(text: string): string {
  return text.replace(EMPHASIS, (...args) => {
    const groups = args.at(-1) as Record<string, string | undefined>;
    const bold = groups.bs ?? groups.bu;
    if (bold !== undefined) return `<b>${emphasis(bold)}</b>`;
    return `<i>${emphasis((groups.is ?? groups.iu)!)}</i>`;
  });
}

/** One already-escaped line: code spans, https links, bold and italic. */
function inline(escaped: string): string {
  const stash: string[] = [];
  const keep = (html: string) => `${OPEN}${stash.push(html) - 1}${CLOSE}`;

  let text = escaped.replace(/`([^`\n]+)`/g, (_m, code: string) => keep(`<code>${code}</code>`));
  // The URL is stashed whole so emphasis can't rewrite underscores inside it.
  text = text.replace(LINK, (_m, label: string, url: string) => keep(`<a href="${url}">${emphasis(label)}</a>`));
  text = emphasis(text);

  let previous: string;
  do {
    previous = text;
    text = text.replace(SENTINEL, (_m, i: string) => stash[Number(i)]!);
  } while (text !== previous);
  return text;
}

/**
 * Converts a model's Markdown to Telegram's HTML subset. Everything is escaped first, so raw HTML
 * from the model never reaches Telegram as markup, and only https links become `<a>`.
 */
export function toTelegramHtml(markdown: string): string {
  const out: string[] = [];
  let fence: string[] | null = null;

  for (const rawLine of markdown.replace(/\r\n?/g, "\n").replace(new RegExp(`[${SENTINELS}]`, "g"), "").split("\n")) {
    if (/^\s*```/.test(rawLine)) {
      if (fence === null) {
        fence = [];
      } else {
        out.push(`<pre>${escapeHtml(fence.join("\n"))}</pre>`);
        fence = null;
      }
      continue;
    }
    if (fence !== null) {
      fence.push(rawLine);
      continue;
    }

    const line = escapeHtml(rawLine);
    const heading = /^ {0,3}#{1,6}\s+(.*?)(?:\s+#+)?\s*$/.exec(line);
    if (heading) {
      out.push(`<b>${inline(heading[1]!).replace(/<\/?b>/g, "")}</b>`);
      continue;
    }
    out.push(inline(line.replace(/^(\s*)[-*]\s+/, "$1• ")));
  }

  if (fence !== null) out.push(`<pre>${escapeHtml(fence.join("\n"))}</pre>`);
  return out.join("\n");
}
