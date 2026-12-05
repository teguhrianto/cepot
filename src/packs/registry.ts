import generalPackJson from "../../packs/general/pack.json";
import generalOnboarding from "../../packs/general/brand-onboarding.md";
import generalSystem from "../../packs/general/system.md";
import umrohChecklistJson from "../../packs/umroh-consultant/checklist.json";
import umrohOnboarding from "../../packs/umroh-consultant/brand-onboarding.md";
import umrohPackJson from "../../packs/umroh-consultant/pack.json";
import umrohPaymentStagesJson from "../../packs/umroh-consultant/payment-stages.json";
import umrohSystem from "../../packs/umroh-consultant/system.md";
import carouselWriter from "../../packs/umroh-consultant/skills/carousel-writer.md";
import contentIdeas from "../../packs/umroh-consultant/skills/content-ideas.md";
import followUpMessage from "../../packs/umroh-consultant/skills/follow-up-message.md";
import videoScript from "../../packs/umroh-consultant/skills/video-script.md";
import { PACK_NAMES, isPackName, type PackName } from "./names";
import { parseOnboarding, parseSkill } from "./parse";
import type { Pack, PackChecklistItem, PackMeta, PackOnboarding, PackPaymentStage, PackSkill } from "./types";

export { DEFAULT_PACK, PACK_NAMES, isPackName, type PackName } from "./names";

function fail(file: string, message: string): never {
  throw new Error(`${file}: ${message}`);
}

function readMeta(raw: { name: string; language: string; timezone: string; briefTime: string }, file: string): PackMeta {
  const values = [raw.name, raw.language, raw.timezone, raw.briefTime];
  if (values.some((value) => typeof value !== "string" || value.trim() === "")) {
    fail(file, "name, language, timezone and briefTime must be non-empty strings");
  }
  return { name: raw.name, language: raw.language, timezone: raw.timezone, briefTime: raw.briefTime };
}

function readSkill(name: string, markdown: string, file: string): PackSkill {
  try {
    return parseSkill(name, markdown);
  } catch (error) {
    fail(file, error instanceof Error ? error.message : String(error));
  }
}

function readOnboarding(markdown: string, file: string): PackOnboarding {
  try {
    return parseOnboarding(markdown);
  } catch (error) {
    fail(file, error instanceof Error ? error.message : String(error));
  }
}

function readChecklist(raw: readonly unknown[], file: string): PackChecklistItem[] {
  return raw.map((value, index) => {
    if (typeof value !== "object" || value === null) fail(file, `item ${index + 1} must be an object`);
    const item = value as Record<string, unknown>;
    if (typeof item.key !== "string" || item.key === "") fail(file, `item ${index + 1} needs a "key"`);
    if (typeof item.label !== "string" || item.label === "") fail(file, `item ${index + 1} needs a "label"`);
    if (item.note !== undefined && typeof item.note !== "string") fail(file, `item ${index + 1} has a non-string "note"`);
    return item.note === undefined
      ? { key: item.key, label: item.label }
      : { key: item.key, label: item.label, note: item.note };
  });
}

function readPaymentStages(raw: readonly unknown[], file: string): PackPaymentStage[] {
  return raw.map((value, index) => {
    if (typeof value !== "object" || value === null) fail(file, `stage ${index + 1} must be an object`);
    const stage = value as Record<string, unknown>;
    if (typeof stage.key !== "string" || stage.key === "") fail(file, `stage ${index + 1} needs a "key"`);
    if (typeof stage.label !== "string" || stage.label === "") fail(file, `stage ${index + 1} needs a "label"`);
    if (stage.due === "at_booking") return { key: stage.key, label: stage.label, due: stage.due };

    const due = stage.due;
    if (typeof due === "object" && due !== null) {
      const days = (due as Record<string, unknown>).daysBeforeDeparture;
      if (typeof days === "number" && Number.isInteger(days) && days >= 0) {
        return { key: stage.key, label: stage.label, due: { daysBeforeDeparture: days } };
      }
    }
    fail(file, `stage "${stage.key}" needs due "at_booking" or { "daysBeforeDeparture": n }`);
  });
}

function buildGeneral(): Pack {
  const dir = "packs/general";
  return {
    meta: readMeta(generalPackJson, `${dir}/pack.json`),
    system: generalSystem.trim(),
    onboarding: readOnboarding(generalOnboarding, `${dir}/brand-onboarding.md`),
    skills: [],
    checklist: [],
    paymentStages: [],
  };
}

function buildUmroh(): Pack {
  const dir = "packs/umroh-consultant";
  const skills = [
    readSkill("content-ideas", contentIdeas, `${dir}/skills/content-ideas.md`),
    readSkill("carousel-writer", carouselWriter, `${dir}/skills/carousel-writer.md`),
    readSkill("video-script", videoScript, `${dir}/skills/video-script.md`),
    readSkill("follow-up-message", followUpMessage, `${dir}/skills/follow-up-message.md`),
  ];
  return {
    meta: readMeta(umrohPackJson, `${dir}/pack.json`),
    system: umrohSystem.trim(),
    onboarding: readOnboarding(umrohOnboarding, `${dir}/brand-onboarding.md`),
    skills,
    checklist: readChecklist(umrohChecklistJson, `${dir}/checklist.json`),
    paymentStages: readPaymentStages(umrohPaymentStagesJson, `${dir}/payment-stages.json`),
  };
}

/** Built lazily once per pack and reused for the life of the isolate. */
const cache = new Map<PackName, Pack>();

/**
 * Load a bundled pack by name. An unknown name throws an error naming the packs
 * that are available, so a bad config fails loudly instead of guessing.
 */
export function loadPack(name: string): Pack {
  if (!isPackName(name)) {
    throw new Error(`unknown pack "${name}"; available packs: ${PACK_NAMES.join(", ")}`);
  }

  const cached = cache.get(name);
  if (cached) return cached;

  const pack = name === "general" ? buildGeneral() : buildUmroh();
  cache.set(name, pack);
  return pack;
}
