export type ProviderId =
  | "workers-ai"
  | "openrouter"
  | "anthropic"
  | "openai"
  | "google"
  | "groq"
  | "nvidia"
  | "openai-compatible";
export type Role = "chat" | "writing" | "background";
/** Written "provider/model"; the model part may itself contain slashes. */
export interface ModelSpec {
  provider: ProviderId;
  model: string;
}
export type RoleModels = Record<Role, ModelSpec[]>;

const PROVIDERS: readonly ProviderId[] = [
  "workers-ai",
  "openrouter",
  "anthropic",
  "openai",
  "google",
  "groq",
  "nvidia",
  "openai-compatible",
];
const ROLES: readonly Role[] = ["chat", "writing", "background"];

/** Splits on the first "/" only. Throws an Error naming the bad spec. */
export function parseModelSpec(s: string): ModelSpec {
  const i = s.indexOf("/");
  const provider = i < 0 ? "" : s.slice(0, i);
  const model = i < 0 ? "" : s.slice(i + 1);
  if (!model) throw new Error(`Invalid model spec "${s}": expected "provider/model"`);
  if (!(PROVIDERS as readonly string[]).includes(provider)) {
    throw new Error(`Invalid model spec "${s}": unknown provider "${provider}"`);
  }
  return { provider: provider as ProviderId, model };
}

export function formatModelSpec(m: ModelSpec): string {
  return `${m.provider}/${m.model}`;
}

/** Content keywords that mark a turn as a writing task (rule-based, no model call). */
const CONTENT_KEYWORDS = ["naskah", "caption", "carousel", "video", "posting", "konten"] as const;

/** Picks the role for a turn: "writing" when the text looks like content, else "chat". */
export function classifyRole(text: string): Role {
  const lower = text.toLowerCase();
  return CONTENT_KEYWORDS.some((k) => lower.includes(k)) ? "writing" : "chat";
}

export function isFreeModel(m: ModelSpec, opts: { openaiCompatibleFree: boolean; googleFree?: boolean }): boolean {
  switch (m.provider) {
    case "workers-ai":
      return true;
    case "openrouter":
      return m.model.endsWith(":free");
    case "groq":
    case "nvidia":
      return true;
    case "google":
      return opts.googleFree ?? true;
    case "openai-compatible":
      return opts.openaiCompatibleFree;
    default:
      return false;
  }
}

const CHAT_DEFAULTS = [
  "openrouter/nvidia/nemotron-3-ultra-550b-a55b:free",
  "openrouter/nvidia/nemotron-3.5-super-vl:free",
  "workers-ai/@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  "workers-ai/@cf/openai/gpt-oss-120b",
];

// From the M0 bake-off. Update after the writing rating, in a one-line change.
const DEFAULT_SPECS: Record<Role, string[]> = {
  chat: CHAT_DEFAULTS,
  writing: CHAT_DEFAULTS,
  background: [
    "workers-ai/@cf/meta/llama-3.3-70b-instruct-fp8-fast",
    "workers-ai/@cf/openai/gpt-oss-120b",
    "openrouter/nvidia/nemotron-3.5-super-vl:free",
  ],
};

export const DEFAULT_ROLE_MODELS: RoleModels = {
  chat: DEFAULT_SPECS.chat.map(parseModelSpec),
  writing: DEFAULT_SPECS.writing.map(parseModelSpec),
  background: DEFAULT_SPECS.background.map(parseModelSpec),
};

/**
 * `stored` is settings.value for key "models" (JSON object of role -> spec strings), or null.
 * Never leaves a role without a model: invalid JSON, a non-object, a non-array role, or a role
 * that ends up empty (invalid specs skipped, paid specs filtered) falls back to that role's
 * `opts.defaults` (the profile's order), or `DEFAULT_ROLE_MODELS` when none is given.
 * Invalid spec strings are skipped silently; paid specs removed by the guard are reported in `dropped`.
 */
export function loadRoleModels(
  stored: string | null,
  opts: { allowPaid: boolean; openaiCompatibleFree: boolean; googleFree?: boolean; defaults?: RoleModels },
): { roles: RoleModels; dropped: ModelSpec[] } {
  let parsed: unknown = null;
  if (stored !== null) {
    try {
      parsed = JSON.parse(stored);
    } catch {
      parsed = null;
    }
  }
  const obj = parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};

  const dropped: ModelSpec[] = [];
  const defaults = opts.defaults ?? DEFAULT_ROLE_MODELS;
  const roles = {} as RoleModels;
  for (const role of ROLES) {
    const raw = obj[role];
    const kept: ModelSpec[] = [];
    if (Array.isArray(raw)) {
      for (const item of raw) {
        if (typeof item !== "string") continue;
        let spec: ModelSpec;
        try {
          spec = parseModelSpec(item);
        } catch {
          continue;
        }
        if (opts.allowPaid || isFreeModel(spec, opts)) kept.push(spec);
        else dropped.push(spec);
      }
    }
    const list = kept.length > 0 ? kept : defaults[role].map((m) => ({ ...m }));
    // Workers AI is the last resort for every role (spec §5.1), whatever the override says.
    if (!list.some((m) => m.provider === "workers-ai")) {
      const fallback = defaults[role].find((m) => m.provider === "workers-ai");
      if (fallback) list.push({ ...fallback });
    }
    roles[role] = list;
  }
  return { roles, dropped };
}
