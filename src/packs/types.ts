/** The brand-profile fields a pack may ask about during onboarding. */
export type BrandField = "story" | "voice" | "audience" | "offers" | "pillars" | "wordsUse" | "wordsAvoid";

export const BRAND_FIELDS: readonly BrandField[] = [
  "story",
  "voice",
  "audience",
  "offers",
  "pillars",
  "wordsUse",
  "wordsAvoid",
];

export interface PackMeta {
  name: string;
  language: string;
  timezone: string;
  briefTime: string;
}

export interface OnboardingQuestion {
  key: BrandField;
  prompt: string;
}

export interface PackOnboarding {
  intro: string;
  questions: OnboardingQuestion[];
}

export interface PackSkill {
  name: string;
  description: string;
  body: string;
}

export interface PackChecklistItem {
  key: string;
  label: string;
  note?: string;
}

export type PackPaymentStage =
  | { key: string; label: string; due: "at_booking" }
  | { key: string; label: string; due: { daysBeforeDeparture: number } };

export interface Pack {
  meta: PackMeta;
  system: string;
  onboarding: PackOnboarding;
  skills: PackSkill[];
  checklist: PackChecklistItem[];
  paymentStages: PackPaymentStage[];
}
