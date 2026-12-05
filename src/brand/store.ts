export const BRAND_FIELD_MAX_CHARS = 2000;

export interface BrandProfile {
  story: string;
  voice: string;
  audience: string;
  offers: string;
  pillars: string;
  wordsUse: string;
  wordsAvoid: string;
  voiceId: string;
  voiceStyle: string;
  updatedAt: number;
}

export type BrandPatch = Partial<Omit<BrandProfile, "updatedAt">>;

type BrandRow = {
  story: string;
  voice: string;
  audience: string;
  offers: string;
  pillars: string;
  words_use: string;
  words_avoid: string;
  voice_id: string;
  voice_style: string;
  updated_at: number;
};

const COLUMNS = "story, voice, audience, offers, pillars, words_use, words_avoid, voice_id, voice_style, updated_at";

const EMPTY: BrandProfile = {
  story: "",
  voice: "",
  audience: "",
  offers: "",
  pillars: "",
  wordsUse: "",
  wordsAvoid: "",
  voiceId: "",
  voiceStyle: "",
  updatedAt: 0,
};

function toProfile(r: BrandRow): BrandProfile {
  return {
    story: r.story,
    voice: r.voice,
    audience: r.audience,
    offers: r.offers,
    pillars: r.pillars,
    wordsUse: r.words_use,
    wordsAvoid: r.words_avoid,
    voiceId: r.voice_id,
    voiceStyle: r.voice_style,
    updatedAt: Number(r.updated_at),
  };
}

/** Trim a patched field; an absent field keeps its stored value. Every field is capped at BRAND_FIELD_MAX_CHARS. */
function clean(value: string | undefined, stored: string): string {
  return value === undefined ? stored : value.trim().slice(0, BRAND_FIELD_MAX_CHARS);
}

/** The single-row brand profile that pack onboarding fills in, read before every turn to build the prompt. */
export class BrandStore {
  constructor(
    private readonly sql: SqlStorage,
    private readonly now: () => number,
  ) {}

  get(): BrandProfile {
    const row = this.sql
      .exec<BrandRow>(`SELECT ${COLUMNS} FROM brand_profile WHERE id = 1`)
      .toArray()[0];
    return row ? toProfile(row) : { ...EMPTY };
  }

  /** True only when no row has been stored; a stored row with all-empty fields is not empty. */
  isEmpty(): boolean {
    return this.sql.exec("SELECT 1 FROM brand_profile WHERE id = 1").toArray().length === 0;
  }

  /** Apply a partial profile: trim, cap, and upsert row id 1. Fields absent from the patch keep their stored value. */
  update(patch: BrandPatch): BrandProfile {
    const stored = this.get();
    const next: BrandProfile = {
      story: clean(patch.story, stored.story),
      voice: clean(patch.voice, stored.voice),
      audience: clean(patch.audience, stored.audience),
      offers: clean(patch.offers, stored.offers),
      pillars: clean(patch.pillars, stored.pillars),
      wordsUse: clean(patch.wordsUse, stored.wordsUse),
      wordsAvoid: clean(patch.wordsAvoid, stored.wordsAvoid),
      voiceId: clean(patch.voiceId, stored.voiceId),
      voiceStyle: clean(patch.voiceStyle, stored.voiceStyle),
      updatedAt: this.now(),
    };
    this.sql.exec(
      `INSERT INTO brand_profile
         (id, story, voice, audience, offers, pillars, words_use, words_avoid, voice_id, voice_style, updated_at)
       VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET
         story = excluded.story, voice = excluded.voice, audience = excluded.audience,
         offers = excluded.offers, pillars = excluded.pillars, words_use = excluded.words_use,
         words_avoid = excluded.words_avoid, voice_id = excluded.voice_id,
         voice_style = excluded.voice_style, updated_at = excluded.updated_at`,
      next.story,
      next.voice,
      next.audience,
      next.offers,
      next.pillars,
      next.wordsUse,
      next.wordsAvoid,
      next.voiceId,
      next.voiceStyle,
      next.updatedAt,
    );
    return this.get();
  }
}
