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

const BR = /<br\s*\/?>/gi;
const SEPARATOR_CELL = /^\s*:?-+:?\s*$/;

/** Splits a table row into trimmed cells; edge pipes are optional and `\|` is a literal pipe. */
function splitRow(line: string): string[] {
  let row = line.trim();
  if (row.startsWith("|")) row = row.slice(1);
  if (row.endsWith("|") && !row.endsWith("\\|")) row = row.slice(0, -1);
  return row.split(/(?<!\\)\|/).map((cell) => cell.replace(/\\\|/g, "|").trim());
}

const isSeparator = (line: string) => line.includes("|") && splitRow(line).every((cell) => SEPARATOR_CELL.test(cell));

/** Each `<br>`-separated line of a cell, escaped and formatted on its own. */
function cellLines(cell: string): string[] {
  return cell.split(BR).map((part) => inline(escapeHtml(part.trim())));
}

/** A table row as a bold first cell followed by `Header: cell` lines. */
function tableRow(headers: string[], cells: string[]): string {
  const lines: string[] = [];
  const first = cellLines(cells[0] ?? "").filter(Boolean);
  for (const l of first) lines.push(`<b>${l.replace(/<\/?b>/g, "")}</b>`);
  for (let j = 1; j < headers.length; j++) {
    const parts = cellLines(cells[j] ?? "");
    if (parts.every((p) => p === "")) continue;
    const label = inline(escapeHtml(headers[j]!.replace(BR, " "))).replace(/<\/?[bi]>/g, "");
    parts[0] = label === "" ? parts[0]! : `${label}: ${parts[0]}`;
    lines.push(...parts);
  }
  return lines.join("\n");
}

/** One ordinary line (no newlines): heading, bullet or inline formatting. */
function plainLine(rawLine: string): string {
  const line = escapeHtml(rawLine);
  const heading = /^ {0,3}#{1,6}\s+(.*?)(?:\s+#+)?\s*$/.exec(line);
  if (heading) return `<b>${inline(heading[1]!).replace(/<\/?b>/g, "")}</b>`;
  return inline(line.replace(/^(\s*)[-*]\s+/, "$1• "));
}

/**
 * Converts a model's Markdown to Telegram's HTML subset. Everything is escaped first, so raw HTML
 * from the model never reaches Telegram as markup, and only https links become `<a>`. The one
 * exception is `<br>`, which becomes a newline. GFM tables become plain blocks, since Telegram
 * cannot render tables.
 */
export function toTelegramHtml(markdown: string): string {
  const out: string[] = [];
  let fence: string[] | null = null;
  const lines = markdown.replace(/\r\n?/g, "\n").replace(new RegExp(`[${SENTINELS}]`, "g"), "").split("\n");

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i]!;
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

    if (rawLine.includes("|") && i + 1 < lines.length && isSeparator(lines[i + 1]!)) {
      const headers = splitRow(rawLine);
      if (headers.length === splitRow(lines[i + 1]!).length) {
        const blocks: string[] = [];
        i += 2;
        while (i < lines.length && lines[i]!.trim() !== "" && lines[i]!.includes("|") && !/^\s*```/.test(lines[i]!)) {
          const block = tableRow(headers, splitRow(lines[i]!));
          if (block !== "") blocks.push(block);
          i++;
        }
        i--;
        if (blocks.length > 0) out.push(blocks.join("\n\n"));
        continue;
      }
    }

    for (const part of rawLine.split(BR)) out.push(plainLine(part));
  }

  if (fence !== null) out.push(`<pre>${escapeHtml(fence.join("\n"))}</pre>`);
  return out.join("\n");
}
