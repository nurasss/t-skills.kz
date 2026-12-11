/**
 * Teen career matching:
 * - v1: traitScore × weight + бонусы value_fit / subject.
 * - v2: traitScore приводится к опорной норме весов (× REF / ‖w‖).
 * - ent-v9: взвешенная сумма трех блоков:
 *   Score_total = 0.35 * S_subjects + 0.20 * S_values + 0.45 * S_traits
 *   (тождественно totalScore = traitScore + valueBonus + subjectBonus).
 */
import {
  TEEN_CAREER_REFERENCE_WEIGHT_NORM,
  TEEN_ENT_V9_MAX_TRAIT_WEIGHT_SUM,
  TEEN_ENT_V9_MAX_VALUE_POINTS,
  TEEN_ENT_V9_WEIGHT_SUBJECTS,
  TEEN_ENT_V9_WEIGHT_TRAITS,
  TEEN_ENT_V9_WEIGHT_VALUES,
  TEEN_SUBJECT_BONUS,
  TEEN_TRAIT_IDS,
  TEEN_VALUE_FIT_BONUS,
  TEEN_VALUE_FIT_TOP,
  type TeenOnboarding,
  type TeenProfession,
  type TeenStage1Totals,
  type TeenSubjectId,
  type TeenTraitId,
  type TeenValueId,
} from "@/lib/t-skills/teen/taxonomy";
import { normalizeTeenTotal, rankTeenTraitIds } from "@/lib/t-skills/teen/scoring";

export type TeenCareerScore = {
  professionId: string;
  traitScore: number;
  valueBonus: number;
  subjectBonus: number;
  totalScore: number;
};

export const TEEN_CAREER_MATCHING_V2 = "teen-career-matching-v2" as const;
export const TEEN_CAREER_MATCHING_ENT_V9 = "teen-career-matching-ent-v9" as const;

function weightNorm(profession: TeenProfession) {
  return Math.sqrt(Object.values(profession.traitWeights).reduce((sum, weight) => sum + (weight ?? 0) ** 2, 0));
}

function round6(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

/**
 * Шаг 3.1 (v9): двухступенчатая система весов для 25 качеств пользователя по рангу (1..25):
 * - Зона 1 («Десять опор», места 1–10): 1.00 - 0.04 * (r - 1)  (1→1.00, 5→0.84, 10→0.64)
 * - Зона 2 (Середина профиля, места 11–20): 0.45 - 0.03 * (r - 11) (11→0.45, 15→0.33, 20→0.18)
 * - Зона 3 (Хвост профиля, места 21–25): 0.08 - 0.015 * (r - 21) (21→0.08, 25→0.02)
 * - Вне списка 1..25: 0
 */
export function userTraitRankWeightV9(rank: number): number {
  if (!Number.isInteger(rank) || rank < 1 || rank > 25) return 0;
  if (rank <= 10) return round6(1.0 - 0.04 * (rank - 1));
  if (rank <= 20) return round6(0.45 - 0.03 * (rank - 11));
  return round6(0.08 - 0.015 * (rank - 21));
}

/**
 * Блок 1 (v9): Расчет балла по Предметам (S_предметы ∈ [0.10, 1.00]).
 */
export function scoreEntV9Subjects(
  profession: TeenProfession,
  userSubjects: readonly TeenSubjectId[],
): number {
  const chosen = new Set(userSubjects);
  if (chosen.size === 0) return 0.1;

  const ent = profession.entV9;
  if (!ent) {
    const matched = profession.subjectTags.filter((tag) => chosen.has(tag)).length;
    if (matched >= 3) return 1.0;
    if (matched === 2) return 0.88;
    if (matched === 1) return 0.45;
    return 0.1;
  }

  const allNeeded = new Set(ent.neededSubjects);
  const allUseful = new Set(ent.usefulSubjects);
  const allAux = new Set<TeenSubjectId>([
    ...ent.neededSubjects,
    ...ent.usefulSubjects,
    ...ent.primaryPairs.flat(),
    ...ent.secondaryPairs.flat(),
  ]);

  let bestScore = 0.1;

  // 1. Основная пара профильных предметов
  for (const pair of ent.primaryPairs) {
    if (pair.length >= 2) {
      if (pair.every((s) => chosen.has(s))) {
        const pairSet = new Set(pair);
        const hasThird = [...chosen].some((s) => !pairSet.has(s) && allAux.has(s));
        bestScore = Math.max(bestScore, hasThird ? 1.0 : 0.88);
      }
    } else if (pair.length === 1) {
      const profSubj = pair[0]!;
      if (chosen.has(profSubj)) {
        const otherNeeded = [...chosen].filter((s) => s !== profSubj && allNeeded.has(s));
        const otherUseful = [...chosen].filter((s) => s !== profSubj && !allNeeded.has(s) && allUseful.has(s));
        const totalOther = otherNeeded.length + otherUseful.length;
        if (totalOther >= 2) {
          bestScore = Math.max(bestScore, 1.0);
        } else if (otherNeeded.length >= 1) {
          bestScore = Math.max(bestScore, 0.88);
        } else if (otherUseful.length >= 1) {
          bestScore = Math.max(bestScore, 0.65);
        } else {
          bestScore = Math.max(bestScore, 0.45);
        }
      }
    }
  }

  if (bestScore >= 1.0) return 1.0;

  // 2. Второстепенная пара профильных предметов (в скобках)
  for (const pair of ent.secondaryPairs) {
    if (pair.length >= 2 && pair.every((s) => chosen.has(s))) {
      const pairSet = new Set(pair);
      const hasThird = [...chosen].some((s) => !pairSet.has(s) && allAux.has(s));
      bestScore = Math.max(bestScore, hasThird ? 0.78 : 0.65);
    }
  }

  if (bestScore >= 0.78) return bestScore;

  // 3. Совпал 1 профильный предмет (+ вспомогательные или без них)
  const profileSubjects = new Set<TeenSubjectId>([
    ...ent.primaryPairs.flat(),
    ...ent.secondaryPairs.flat(),
  ]);
  const matchedProfile = [...chosen].filter((s) => profileSubjects.has(s));
  if (matchedProfile.length >= 1) {
    const hasAux = [...chosen].some(
      (s) => s !== matchedProfile[0] && (allNeeded.has(s) || allUseful.has(s) || profileSubjects.has(s)),
    );
    bestScore = Math.max(bestScore, hasAux ? 0.65 : 0.45);
  }

  if (bestScore >= 0.45) return bestScore;

  // 4. Совпали только нужные или полезные предметы (0.25 - 0.45)
  const neededCount = [...chosen].filter((s) => allNeeded.has(s)).length;
  const usefulCount = [...chosen].filter((s) => !allNeeded.has(s) && allUseful.has(s)).length;
  const totalAuxCount = neededCount + usefulCount;

  if (totalAuxCount >= 3 || neededCount >= 2 || (neededCount >= 1 && usefulCount >= 1)) {
    return 0.45;
  }
  if (neededCount === 1 || usefulCount === 2) {
    return 0.35;
  }
  if (usefulCount === 1) {
    return 0.25;
  }

  // 5. Нет пересечений
  return 0.1;
}

/**
 * Блок 2 (v9): Расчет балла по Ценностям (S_ценности ∈ [0, 1]).
 * 1-я ценность профессии = 3 балла, 2-я = 2 балла, 3-я = 1 балл, 4-я (если есть) = 1 балл.
 * Максимум 6 баллов; нормализация / 6.
 */
export function scoreEntV9Values(
  profession: TeenProfession,
  userTopValues: readonly TeenValueId[],
): number {
  const topSet = new Set(userTopValues.slice(0, TEEN_VALUE_FIT_TOP));
  const pointsByPosition = [3, 2, 1, 1];
  let points = 0;
  profession.valueFit.slice(0, 4).forEach((valueId, index) => {
    if (topSet.has(valueId)) {
      points += pointsByPosition[index] ?? 0;
    }
  });
  return round6(Math.min(points, TEEN_ENT_V9_MAX_VALUE_POINTS) / TEEN_ENT_V9_MAX_VALUE_POINTS);
}

/**
 * Блок 3 (v9): Расчет балла по Качествам (S_качества ∈ [0, 1]).
 * Сумма Weight_user(rank(Q_i)) * W_prof(Q_i) / 21.
 */
export function scoreEntV9Traits(
  profession: TeenProfession,
  userTraitRanks: ReadonlyMap<TeenTraitId, number>,
): number {
  let rawTraitScore = 0;
  for (const [traitId, profWeight] of Object.entries(profession.traitWeights)) {
    if (typeof profWeight !== "number" || profWeight <= 0) continue;
    const rank = userTraitRanks.get(traitId as TeenTraitId) ?? 0;
    rawTraitScore += userTraitRankWeightV9(rank) * profWeight;
  }
  return round6(rawTraitScore / TEEN_ENT_V9_MAX_TRAIT_WEIGHT_SUM);
}

/**
 * Полный расчет и ранжирование профессий по математической формуле ЕНТ v9:
 * Score_total = 0.35 * S_subjects + 0.20 * S_values + 0.45 * S_traits.
 */
export function scoreTeenCareersEntV9(
  totals: TeenStage1Totals,
  catalog: readonly TeenProfession[],
  onboarding: TeenOnboarding,
  tieBreak?: TeenStage1Totals,
): TeenCareerScore[] {
  const orderedTraits = rankTeenTraitIds(totals, tieBreak);
  const rankMap = new Map<TeenTraitId, number>(orderedTraits.map((traitId, index) => [traitId, index + 1]));
  const topValues = onboarding.valueRanking.slice(0, TEEN_VALUE_FIT_TOP);

  return catalog
    .filter((profession) => profession.active)
    .map((profession) => {
      const sSubjects = scoreEntV9Subjects(profession, onboarding.subjects);
      const sValues = scoreEntV9Values(profession, topValues);
      const sTraits = scoreEntV9Traits(profession, rankMap);
      const traitScore = round6(TEEN_ENT_V9_WEIGHT_TRAITS * sTraits);
      const valueBonus = round6(TEEN_ENT_V9_WEIGHT_VALUES * sValues);
      const subjectBonus = round6(TEEN_ENT_V9_WEIGHT_SUBJECTS * sSubjects);
      const totalScore = round6(traitScore + valueBonus + subjectBonus);
      return { professionId: profession.id, traitScore, valueBonus, subjectBonus, totalScore };
    })
    .sort((a, b) => b.totalScore - a.totalScore || (a.professionId < b.professionId ? -1 : 1));
}

export function scoreTeenCareers(
  totals: TeenStage1Totals,
  catalog: readonly TeenProfession[],
  onboarding: TeenOnboarding,
  matchingVersion: string = "teen-career-matching-v1",
  tieBreak?: TeenStage1Totals,
): TeenCareerScore[] {
  if (
    matchingVersion === TEEN_CAREER_MATCHING_ENT_V9 ||
    (catalog.length > 0 && catalog.every((profession) => Boolean(profession.entV9)))
  ) {
    return scoreTeenCareersEntV9(totals, catalog, onboarding, tieBreak);
  }
  const normalizeWeights = matchingVersion === TEEN_CAREER_MATCHING_V2;
  const topValues = new Set(onboarding.valueRanking.slice(0, TEEN_VALUE_FIT_TOP));
  const subjects = new Set(onboarding.subjects);
  return catalog
    .filter((profession) => profession.active)
    .map((profession) => {
      let traitScore = 0;
      for (const traitId of TEEN_TRAIT_IDS) {
        const weight = profession.traitWeights[traitId as TeenTraitId] ?? 0;
        if (weight !== 0) traitScore += normalizeTeenTotal(totals[traitId as TeenTraitId]) * weight;
      }
      if (normalizeWeights) {
        const norm = weightNorm(profession);
        traitScore = norm > 0 ? (traitScore * TEEN_CAREER_REFERENCE_WEIGHT_NORM) / norm : 0;
      }
      const valueBonus = profession.valueFit.some((value) => topValues.has(value)) ? TEEN_VALUE_FIT_BONUS : 0;
      const subjectBonus = profession.subjectTags.some((subject) => subjects.has(subject)) ? TEEN_SUBJECT_BONUS : 0;
      const totalScore = traitScore + valueBonus + subjectBonus;
      return { professionId: profession.id, traitScore, valueBonus, subjectBonus, totalScore };
    })
    .sort((a, b) => b.totalScore - a.totalScore || (a.professionId < b.professionId ? -1 : 1));
}

export function topTeenCareers(
  totals: TeenStage1Totals,
  catalog: readonly TeenProfession[],
  onboarding: TeenOnboarding,
  count = 5,
  matchingVersion?: string,
  tieBreak?: TeenStage1Totals,
): TeenCareerScore[] {
  return scoreTeenCareers(totals, catalog, onboarding, matchingVersion, tieBreak).slice(0, count);
}
