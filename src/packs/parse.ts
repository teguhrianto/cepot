import {
  BRAND_FIELDS,
  type BrandField,
  type OnboardingQuestion,
  type PackOnboarding,
  type PackSkill,
} from "./types";

/** Split Markdown into lines, normalising CRLF and a leading BOM. */
function linesOf(markdown: string): string[] {
  return markdown.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split("\n");
}

function assertTitle(lines: string[], what: string): void {
  const first = lines[0] ?? "";
  if (!first.startsWith("# ") || first.slice(2).trim() === "") {
    throw new Error(`${what}: first line must be "# <Title>"`);
  }
}

function isBrandField(value: string): value is BrandField {
  return (BRAND_FIELDS as readonly string[]).includes(value);
}

/**
 * Parse a skill file: `# <Title>`, then the first `> <description>` line, then
 * the body. The body is everything after the description, trimmed.
 */
export function parseSkill(name: string, markdown: string): PackSkill {
  const lines = linesOf(markdown);
  assertTitle(lines, `skill "${name}"`);

  const descriptionIndex = lines.findIndex((line, index) => index > 0 && line.startsWith("> "));
  if (descriptionIndex === -1) {
    throw new Error(`skill "${name}": missing "> <description>" line`);
  }

  const description = lines[descriptionIndex]!.slice(2).trim();
  if (description === "") throw new Error(`skill "${name}": empty description`);

  const body = lines.slice(descriptionIndex + 1).join("\n").trim();
  if (body === "") throw new Error(`skill "${name}": empty body`);

  return { name, description, body };
}

/**
 * Parse an onboarding file: `# <Title>`, the intro paragraph(s), then one
 * `## <field>` section per question whose body is the question.
 */
export function parseOnboarding(markdown: string): PackOnboarding {
  const lines = linesOf(markdown);
  assertTitle(lines, "onboarding");

  const sections: { key: string; start: number }[] = [];
  for (let index = 1; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (line.startsWith("## ")) sections.push({ key: line.slice(3).trim(), start: index });
  }

  const firstSection = sections[0]?.start ?? lines.length;
  const intro = lines.slice(1, firstSection).join("\n").trim();
  if (intro === "") throw new Error('onboarding: intro before the first "## <field>" is missing');
  if (sections.length === 0) throw new Error('onboarding: no "## <field>" questions');

  const questions: OnboardingQuestion[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < sections.length; index += 1) {
    const section = sections[index]!;
    const end = sections[index + 1]?.start ?? lines.length;
    const prompt = lines.slice(section.start + 1, end).join("\n").trim();

    if (!isBrandField(section.key)) {
      throw new Error(`onboarding: unknown question field "${section.key}"`);
    }
    if (seen.has(section.key)) {
      throw new Error(`onboarding: duplicate question field "${section.key}"`);
    }
    seen.add(section.key);
    if (prompt === "") throw new Error(`onboarding: empty prompt for field "${section.key}"`);

    questions.push({ key: section.key, prompt });
  }

  return { intro, questions };
}
