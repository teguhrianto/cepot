/**
 * Languages the bot's own messages can use. This module has no imports on
 * purpose: `scripts/setup-plan.ts` runs under Node via tsx.
 */
export const LANGUAGES = ["en", "id"] as const;

export type Language = (typeof LANGUAGES)[number];

export const DEFAULT_LANGUAGE: Language = "en";

export function isLanguage(value: string): value is Language {
  return (LANGUAGES as readonly string[]).includes(value);
}
