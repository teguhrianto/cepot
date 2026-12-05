/**
 * Pack names and the default pack. This module has no file imports on purpose:
 * `scripts/setup-plan.ts` runs under Node via tsx and cannot load Markdown, so
 * config and setup import only this file.
 */
export const PACK_NAMES = ["general", "umroh-consultant"] as const;

export type PackName = (typeof PACK_NAMES)[number];

export const DEFAULT_PACK: PackName = "general";

export function isPackName(name: string): name is PackName {
  return (PACK_NAMES as readonly string[]).includes(name);
}
