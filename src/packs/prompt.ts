import type { BrandProfile } from "../brand/store";
import { getCopy } from "../agent/copy";
import type { Language } from "../language";
import type { Pack } from "./types";

/** The brand block in the system prompt never grows past this many characters. */
export const BRAND_BLOCK_MAX_CHARS = 3000;

const ELLIPSIS = "…";

/** The brand fields shown in the prompt, in order, with their Indonesian labels. */
const BRAND_LABELS: readonly (readonly [keyof BrandProfile, string])[] = [
  ["story", "Cerita"],
  ["voice", "Gaya bicara"],
  ["audience", "Audiens"],
  ["offers", "Penawaran"],
  ["pillars", "Pilar konten"],
  ["wordsUse", "Kata yang dipakai"],
  ["wordsAvoid", "Kata yang dihindari"],
];

/** One `- name — description` line per skill, under a heading that names `use_skill`. Empty when the pack has none. */
function skillsBlock(pack: Pack): string {
  if (pack.skills.length === 0) return "";
  const lines = pack.skills.map((skill) => `- ${skill.name} — ${skill.description}`);
  return [`Skill tersedia (pakai use_skill(name) untuk memuat instruksinya):`, ...lines].join("\n");
}

/** `Profil brand:` plus one `- Label: value` line per non-empty field, capped with an ellipsis. Empty when every field is empty. */
function brandBlock(brand: BrandProfile): string {
  const lines: string[] = [];
  for (const [key, label] of BRAND_LABELS) {
    const value = brand[key];
    if (typeof value === "string" && value.trim() !== "") lines.push(`- ${label}: ${value}`);
  }
  if (lines.length === 0) return "";
  const block = [`Profil brand:`, ...lines].join("\n");
  return block.length > BRAND_BLOCK_MAX_CHARS ? block.slice(0, BRAND_BLOCK_MAX_CHARS - ELLIPSIS.length) + ELLIPSIS : block;
}

/**
 * The system prompt for one model step: the pack persona, then the language-independent core rules,
 * then the pack's skill list, then the brand profile. The caller appends memories and the summary.
 */
export function buildSystemPrompt(input: {
  pack: Pack;
  brand: BrandProfile;
  today: string;
  language: Language;
}): string {
  const { pack, brand, today, language } = input;
  const sections = [pack.system.trim(), getCopy(language).coreRules(today)];
  const skills = skillsBlock(pack);
  if (skills) sections.push(skills);
  const brandSection = brandBlock(brand);
  if (brandSection) sections.push(brandSection);
  return sections.join("\n\n");
}