/** Teen trait taxonomy and current pipeline contract. */

export const TEEN_VERSION_IDS = {
  assessment: "t-skills-teen-v2",
  itemBank: "t-skills-teen-items-v2",
  traitTaxonomy: "t-skills-teen-traits-v1",
  scoring: "teen-scoring-v2",
  stage2: "teen-clarification-v1",
  careerCatalog: "t-skills-teen-careers-v1",
  careerMatching: "teen-career-matching-v1",
  onboarding: "teen-onboarding-v1",
} as const;

export const TEEN_V1_VERSION_IDS = {
  assessment: "t-skills-teen-v1",
  itemBank: "t-skills-teen-items-v1",
  traitTaxonomy: "t-skills-teen-traits-v1",
  scoring: "teen-scoring-v1",
  stage2: "teen-clarification-v1",
  careerCatalog: "t-skills-teen-careers-v1",
  careerMatching: "teen-career-matching-v1",
  onboarding: "teen-onboarding-v1",
} as const;

export const TEEN_V1_FIX_VERSION_IDS = {
  ...TEEN_V1_VERSION_IDS,
  assessment: "t-skills-teen-v1-fix",
  scoring: "teen-scoring-v2",
} as const;

/**
 * Corrected wording revision (2026-10): same 75 pair structure and trait IDs
 * as v1/v2 source, but short teen-friendly statements from the approved
 * RU/KK DOCX pair. Display follows the documents verbatim (A left, B right)
 * with no balancing swaps, so exposure is not 3:3. Scoring convention is
 * unchanged (teen-scoring-v2: negative selects left, positive selects right).
 */
export const TEEN_V3_VERSION_IDS = {
  assessment: "t-skills-teen-v3",
  itemBank: "t-skills-teen-items-v3",
  traitTaxonomy: "t-skills-teen-traits-v1",
  scoring: "teen-scoring-v2",
  stage2: "teen-clarification-v1",
  careerCatalog: "t-skills-teen-careers-v1",
  careerMatching: "teen-career-matching-v1",
  onboarding: "teen-onboarding-v1",
} as const;

/**
 * Catalog-111 revision: same pairs, layout, scorer, clarification selection
 * and report shape as v3; profession catalog t-skills-teen-careers-v2.
 */
export const TEEN_V4_VERSION_IDS = {
  assessment: "t-skills-teen-v4",
  itemBank: "t-skills-teen-items-v4",
  traitTaxonomy: "t-skills-teen-traits-v1",
  scoring: "teen-scoring-v2",
  stage2: "teen-clarification-v1",
  careerCatalog: "t-skills-teen-careers-v2",
  careerMatching: "teen-career-matching-v1",
  onboarding: "teen-onboarding-v1",
} as const;

/**
 * Accuracy revision (2026-10): same 75 pairs, texts, situational bank and
 * 111 catalog as v4, but balanced 3:3 left/right layout, graph-based trait
 * estimation (teen-scoring-v3) and weight-norm-fair matching
 * (teen-career-matching-v2). See TEEN_SCORING_V3_REPORT.md.
 */
export const TEEN_V5_VERSION_IDS = {
  assessment: "t-skills-teen-v5",
  itemBank: "t-skills-teen-items-v5",
  traitTaxonomy: "t-skills-teen-traits-v1",
  scoring: "teen-scoring-v3",
  stage2: "teen-clarification-v1",
  careerCatalog: "t-skills-teen-careers-v2",
  careerMatching: "teen-career-matching-v2",
  onboarding: "teen-onboarding-v1",
} as const;

export const TEEN_ENT_V9_VERSION_IDS = {
  ...TEEN_V5_VERSION_IDS,
  careerCatalog: "t-skills-teen-careers-ent-v9",
  careerMatching: "teen-career-matching-ent-v9",
} as const;

export const TEEN_TRAIT_IDS = [  "curiosity",
  "strategic-thinking",
  "innovativeness",
  "aesthetic-sense",
  "discipline",
  "result-orientation",
  "organizer",
  "reliability",
  "stress-resilience",
  "adaptability",
  "composure",
  "empathy",
  "harmonizer",
  "team-player",
  "energizer",
  "networker",
  "autonomy",
  "communicator",
  "leadership",
  "analytical-interest",
  "data-systemizing",
  "technical-interest",
  "creative-expression",
  "entrepreneurial-drive",
  "persistence",
] as const;

/**
 * DECIDED-BY-AGENT: adaptability нигде не взвешен в каталоге v1.
 * Считаем намеренным: вес 0 (нейтрально), ничего не выдумываем.
 * Трейт участвует в этапах 1–2 и рейтинге, но не влияет на матчинг профессий.
 */

export type TeenTraitId = (typeof TEEN_TRAIT_IDS)[number];

/** Сырые суммы этапа 1 по трейтам (до нормализации). */
export type TeenStage1Totals = Record<TeenTraitId, number>;

export const TEEN_STATIC_ITEM_COUNT = 75;
export const TEEN_TRAIT_EXPOSURE = 6;

/** Этап 2: топ-30% неоднозначных, не меньше 5 и не больше 15. */
export const TEEN_STAGE2_FRACTION = 0.3;
export const TEEN_STAGE2_MIN = 5;
export const TEEN_STAGE2_MAX = 15;

/** Этап 2: вес точечной коррекции поверх балла этапа 1. */
export const TEEN_STAGE2_CORRECTION_WEIGHT = 2;
/** teen-scoring-v3: один ситуативный ответ весит как одна пара (×2 перевешивал 6 пар). */
export const TEEN_STAGE2_CORRECTION_WEIGHT_V3 = 1;
/** teen-scoring-v3: гребневая регуляризация оценки по графу сравнений. */
export const TEEN_GRAPH_RIDGE = 1;
/**
 * teen-career-matching-v2: опорная L2-норма весов профессии (медиана
 * каталога careers-v2 = √5.25). Балл качества приводится к этой норме,
 * чтобы профессии с большим числом/величиной весов не получали преимущество.
 */
export const TEEN_CAREER_REFERENCE_WEIGHT_NORM = Math.sqrt(5.25);

/** Бонусы матчинга. PENDING_METHODOLOGIST: величины по умолчанию, ждёт методолога. */
export const TEEN_VALUE_FIT_BONUS = 0.15;
export const TEEN_SUBJECT_BONUS = 0.1;

/** Веса блоков алгоритма матчинга профессий ЕНТ v9 (сумма = 1.00). */
export const TEEN_ENT_V9_WEIGHT_SUBJECTS = 0.35;
export const TEEN_ENT_V9_WEIGHT_VALUES = 0.2;
export const TEEN_ENT_V9_WEIGHT_TRAITS = 0.45;
export const TEEN_ENT_V9_MAX_TRAIT_WEIGHT_SUM = 21;
export const TEEN_ENT_V9_MAX_VALUE_POINTS = 6;

/** Сколько топ-ценностей из ранжирования идёт в матчинг. */
export const TEEN_VALUE_FIT_TOP = 3;

export const TEEN_VALUES = [
  "stability",
  "income",
  "growth",
  "value-autonomy",
  "social-impact",
  "creative-freedom",
  "status",
  "work-life-balance",
] as const;

export type TeenValueId = (typeof TEEN_VALUES)[number];

export const TEEN_SUBJECTS = [
  "math",
  "physics",
  "chemistry",
  "biology",
  "geography",
  "informatics",
  "history",
  "social-studies",
  "kazakh",
  "russian",
  "english",
  "creative",
  "pe",
  /** DECIDED-BY-AGENT: «Педагогика» у 11 профессий, нет в исходных 13 — добавлен 14-м, а не выкинут. */
  "pedagogy",
] as const;

export type TeenSubjectId = (typeof TEEN_SUBJECTS)[number];

export type TeenPairwiseItem = {
  id: string;
  leftTraitId: TeenTraitId;
  rightTraitId: TeenTraitId;
};

export type TeenStage2Question = {
  id: string;
  traitId: TeenTraitId;
};

export type TeenEntV9Profile = {
  /** Основная профильная пара предметов ЕНТ (например, [math, informatics]). */
  primaryPairs: TeenSubjectId[][];
  /** Второстепенная пара предметов в скобках (например, [math, geography]). */
  secondaryPairs: TeenSubjectId[][];
  /** Нужные предметы (база). */
  neededSubjects: TeenSubjectId[];
  /** Полезные предметы (прикладные). */
  usefulSubjects: TeenSubjectId[];
  /** Профессии ТиПО (на базе 9/11 кл., без обязательной пары ЕНТ). */
  isTipo: boolean;
};

export type TeenProfession = {
  id: string;
  /** Веса −1..1 в v1/v2 или 6..1 в ENT v9. */
  traitWeights: Partial<Record<TeenTraitId, number>>;
  subjectTags: TeenSubjectId[];
  valueFit: TeenValueId[];
  active: boolean;
  /** Структурированные правила предметов для матчинга ЕНТ v9. */
  entV9?: TeenEntV9Profile;
};

export type TeenOnboarding = {
  /** Полный порядок 8 ценностей, сверху — самое важное. */
  valueRanking: TeenValueId[];
  /** 2–3 выбранных предмета. */
  subjects: TeenSubjectId[];
};

