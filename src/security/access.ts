import type { CepotConfig } from "../config";
import type { ParsedUpdate } from "../telegram/types";

/** Only the owner and helpers, only in private chats. Everything else is silently ignored. */
export function checkAccess(update: ParsedUpdate, config: CepotConfig): "allow" | "ignore" {
  if (update.kind === "ignored" || update.chatType !== "private") return "ignore";
  const allowed = update.fromId === config.ownerId || config.helperIds.includes(update.fromId);
  return allowed ? "allow" : "ignore";
}
