import assert from "node:assert/strict";
import test from "node:test";

import {
  assertTeenCareerCatalogPublishable,
  isTeenCareerCatalogPublishable,
  TEEN_CAREER_CATALOG_ENT_V9,
  teenCareerCatalog,
  teenCareerEntry,
} from "@/lib/t-skills/teen/careers";
import {
  scoreEntV9Subjects,
  scoreEntV9Traits,
  scoreEntV9Values,
  scoreTeenCareers,
  scoreTeenCareersEntV9,
  TEEN_CAREER_MATCHING_ENT_V9,
  topTeenCareers,
  userTraitRankWeightV9,
} from "@/lib/t-skills/teen/matching";
import { teenCareerRanking } from "@/lib/t-skills/teen/runtime";
import {
  TEEN_ENT_V9_MAX_TRAIT_WEIGHT_SUM,
  TEEN_ENT_V9_WEIGHT_SUBJECTS,
  TEEN_ENT_V9_WEIGHT_TRAITS,
  TEEN_ENT_V9_WEIGHT_VALUES,
  TEEN_TRAIT_IDS,
  type TeenOnboarding,
  type TeenStage1Totals,
  type TeenTraitId,
} from "@/lib/t-skills/teen/taxonomy";

test("ENT v9 catalog contains all 67 professions in RU and KK with valid structure", () => {
  const ru = teenCareerCatalog(TEEN_CAREER_CATALOG_ENT_V9, "ru");
  const kk = teenCareerCatalog(TEEN_CAREER_CATALOG_ENT_V9, "kk");
  assert.equal(ru.length, 67);
  assert.equal(kk.length, 67);
  assert.equal(isTeenCareerCatalogPublishable(TEEN_CAREER_CATALOG_ENT_V9), true);
  assert.doesNotThrow(() => assertTeenCareerCatalogPublishable(TEEN_CAREER_CATALOG_ENT_V9));

  for (let i = 0; i < 67; i += 1) {
    const id = `p${String(i + 1).padStart(3, "0")}`;
    const ruEntry = ru[i]!;
    const kkEntry = kk[i]!;
    assert.equal(ruEntry.id, id);
    assert.equal(kkEntry.id, id);
    assert.ok(ruEntry.title.length > 0, `RU title for ${id}`);
    assert.ok(kkEntry.title.length > 0, `KK title for ${id}`);
    assert.ok(ruEntry.sphere.length > 0, `RU sphere for ${id}`);
    assert.ok(kkEntry.sphere.length > 0, `KK sphere for ${id}`);
    assert.ok(ruEntry.description.length > 0, `RU description for ${id}`);
    assert.ok(kkEntry.description.length > 0, `KK description for ${id}`);

    // Each profession has 6 traits with weights {6, 5, 4, 3, 2, 1} summing to 21
    const weights = Object.values(ruEntry.traitWeights).sort((a, b) => (b ?? 0) - (a ?? 0));
    assert.deepEqual(weights, [6, 5, 4, 3, 2, 1], `traitWeights for ${id}`);
    assert.equal(
      weights.reduce((sum, w) => (sum ?? 0) + (w ?? 0), 0),
      TEEN_ENT_V9_MAX_TRAIT_WEIGHT_SUM,
    );
    assert.deepEqual(kkEntry.traitWeights, ruEntry.traitWeights);

    // Each profession has 3 to 4 ordered values
    assert.ok(ruEntry.valueFit.length >= 3 && ruEntry.valueFit.length <= 4, `valueFit length for ${id}`);
    assert.deepEqual(kkEntry.valueFit, ruEntry.valueFit);

    // Each profession has entV9 metadata
    assert.ok(ruEntry.entV9, `entV9 metadata for ${id}`);
    assert.deepEqual(kkEntry.entV9, ruEntry.entV9);
  }
});

test("Block 3.1: stepwise user trait rank weights match the v9 specification across Zones 1, 2, and 3", () => {
  // Zone 1 ("Десять опор", ranks 1..10): 1.00 - 0.04 * (r - 1)
  assert.equal(userTraitRankWeightV9(1), 1.0);
  assert.equal(userTraitRankWeightV9(5), 0.84);
  assert.equal(userTraitRankWeightV9(10), 0.64);

  // Zone 2 (Middle profile, ranks 11..20): 0.45 - 0.03 * (r - 11)
  assert.equal(userTraitRankWeightV9(11), 0.45);
  assert.equal(userTraitRankWeightV9(15), 0.33);
  assert.equal(userTraitRankWeightV9(20), 0.18);

  // Zone 3 (Tail profile, ranks 21..25): 0.08 - 0.015 * (r - 21)
  assert.equal(userTraitRankWeightV9(21), 0.08);
  assert.equal(userTraitRankWeightV9(25), 0.02);

  // Out of bounds
  assert.equal(userTraitRankWeightV9(0), 0);
  assert.equal(userTraitRankWeightV9(26), 0);
});

test("Block 3.2: profession trait score normalizes by 21", () => {
  // p016: Разработчик программного обеспечения
  // Traits: analytical-interest(6), data-systemizing(5), innovativeness(4), persistence(3), composure(2), autonomy(1)
  const dev = teenCareerEntry(TEEN_CAREER_CATALOG_ENT_V9, "p016", "ru")!;
  assert.equal(dev.title, "Разработчик программного обеспечения");
  const idealOrder: TeenTraitId[] = [
    "analytical-interest", // rank 1 -> 1.00 * 6 = 6.00
    "data-systemizing", // rank 2 -> 0.96 * 5 = 4.80
    "innovativeness", // rank 3 -> 0.92 * 4 = 3.68
    "persistence", // rank 4 -> 0.88 * 3 = 2.64
    "composure", // rank 5 -> 0.84 * 2 = 1.68
    "autonomy", // rank 6 -> 0.80 * 1 = 0.80
  ];
  const rest = TEEN_TRAIT_IDS.filter((id) => !idealOrder.includes(id));
  const fullOrder = [...idealOrder, ...rest];
  const rankMap = new Map<TeenTraitId, number>(fullOrder.map((id, idx) => [id, idx + 1]));

  // Expected sum = 6.00 + 4.80 + 3.68 + 2.64 + 1.68 + 0.80 = 19.60
  // Normalized = 19.60 / 21 = 0.933333
  const sTraits = scoreEntV9Traits(dev, rankMap);
  assert.ok(Math.abs(sTraits - 19.6 / 21) < 1e-6);
});

test("Block 2: value score assigns 3, 2, 1, (+1 for 4th) points capped at 6", () => {
  // p012 (Дефектолог / педагог инклюзивного образования) has 3 values: ["social-impact", "stability", "growth"]
  const defectologist = teenCareerEntry(TEEN_CAREER_CATALOG_ENT_V9, "p012", "ru")!;
  assert.deepEqual(defectologist.valueFit, ["social-impact", "stability", "growth"]);

  // Match 1st only -> 3/6 = 0.5
  assert.equal(scoreEntV9Values(defectologist, ["social-impact", "income", "status"]), 0.5);
  // Match 2nd only -> 2/6 = 0.333333
  assert.ok(Math.abs(scoreEntV9Values(defectologist, ["stability", "income", "status"]) - 2 / 6) < 1e-6);
  // Match 3rd only -> 1/6 = 0.166667
  assert.ok(Math.abs(scoreEntV9Values(defectologist, ["growth", "income", "status"]) - 1 / 6) < 1e-6);
  // Match all 3 -> 6/6 = 1.0
  assert.equal(scoreEntV9Values(defectologist, ["social-impact", "stability", "growth"]), 1.0);
  // Match none -> 0
  assert.equal(scoreEntV9Values(defectologist, ["income", "status", "creative-freedom"]), 0);

  // p003 (Врач-специалист узкого профиля) has 4 values: ["status", "income", "growth", "social-impact"]
  const specialistDoc = teenCareerEntry(TEEN_CAREER_CATALOG_ENT_V9, "p003", "ru")!;
  assert.equal(specialistDoc.valueFit.length, 4);
  // Match 4th value only -> 1/6
  assert.ok(Math.abs(scoreEntV9Values(specialistDoc, ["social-impact", "work-life-balance", "creative-freedom"]) - 1 / 6) < 1e-6);
  // Match 1st, 2nd, 4th -> 3 + 2 + 1 = 6/6 = 1.0
  assert.equal(scoreEntV9Values(specialistDoc, ["status", "income", "social-impact"]), 1.0);
});

test("Block 1: subject score implements all 8 ENT v9 rules plus creative and TiPO profiles", () => {
  // p016: Разработчик программного обеспечения (primary: [math, informatics], useful: [physics, english])
  const dev = teenCareerEntry(TEEN_CAREER_CATALOG_ENT_V9, "p016", "ru")!;
  // Rule 1: Primary pair (math + informatics) + 3rd subject (english or physics) -> 1.00
  assert.equal(scoreEntV9Subjects(dev, ["math", "informatics", "english"]), 1.0);
  assert.equal(scoreEntV9Subjects(dev, ["math", "informatics", "physics"]), 1.0);

  // Rule 2: Primary pair (math + informatics) without 3rd relevant subject -> 0.88
  assert.equal(scoreEntV9Subjects(dev, ["math", "informatics"]), 0.88);
  assert.equal(scoreEntV9Subjects(dev, ["math", "informatics", "biology"]), 0.88);

  // Rule 3 & 4: Secondary pair in parentheses
  // p025: "Недра, нефтегаз, геология и геодезия" (primary: [math, physics], secondary: [math, geography], useful: [chemistry, geography])
  const geo = teenCareerEntry(TEEN_CAREER_CATALOG_ENT_V9, "p025", "ru")!;
  assert.equal(scoreEntV9Subjects(geo, ["math", "physics", "chemistry"]), 1.0);
  assert.equal(scoreEntV9Subjects(geo, ["math", "physics"]), 0.88);
  assert.equal(scoreEntV9Subjects(geo, ["math", "geography", "chemistry"]), 0.78);
  assert.equal(scoreEntV9Subjects(geo, ["math", "geography"]), 0.65);

  // Rule 5: 1 profile subject + auxiliary in needed/useful -> 0.65
  assert.equal(scoreEntV9Subjects(dev, ["math", "english"]), 0.65);
  assert.equal(scoreEntV9Subjects(dev, ["informatics", "physics"]), 0.65);

  // Rule 6: Only 1 profile subject matched -> 0.45
  assert.equal(scoreEntV9Subjects(dev, ["math", "biology"]), 0.45);

  // Rule 7: Only needed or useful subjects matched -> 0.25 - 0.45
  assert.equal(scoreEntV9Subjects(dev, ["physics", "biology"]), 0.25); // 1 useful
  assert.equal(scoreEntV9Subjects(dev, ["english", "physics"]), 0.35); // 2 useful
  // p054 (Авиация: primary [math, physics], needed [english, pe])
  const aviation = teenCareerEntry(TEEN_CAREER_CATALOG_ENT_V9, "p054", "ru")!;
  assert.equal(scoreEntV9Subjects(aviation, ["english", "biology"]), 0.35); // 1 needed
  assert.equal(scoreEntV9Subjects(aviation, ["english", "pe"]), 0.45); // 2 needed

  // Rule 8: No intersections -> 0.10
  assert.equal(scoreEntV9Subjects(dev, ["biology", "chemistry", "history"]), 0.1);

  // Creative exam profile (p043 "Фото, видео и графический дизайн": primary [["creative"]], needed ["creative"], useful ["informatics", "english"])
  const graphicDesign = teenCareerEntry(TEEN_CAREER_CATALOG_ENT_V9, "p043", "ru")!;
  assert.equal(scoreEntV9Subjects(graphicDesign, ["creative", "informatics", "english"]), 1.0);
  assert.equal(scoreEntV9Subjects(graphicDesign, ["creative", "informatics"]), 0.65);
  assert.equal(scoreEntV9Subjects(graphicDesign, ["creative", "biology"]), 0.45);

  // TiPO / College + Uni profile (p056 "Диспетчеризация и складская логистика": primary [math, geography], useful [math, geography, informatics])
  const logistics = teenCareerEntry(TEEN_CAREER_CATALOG_ENT_V9, "p056", "ru")!;
  assert.equal(scoreEntV9Subjects(logistics, ["math", "geography", "informatics"]), 1.0);
  assert.equal(scoreEntV9Subjects(logistics, ["math", "geography"]), 0.88);
  assert.equal(scoreEntV9Subjects(logistics, ["math", "informatics"]), 0.65);
  assert.equal(scoreEntV9Subjects(logistics, ["math", "biology"]), 0.45);
});

test("Full ENT v9 ranking computes weighted sum (35% subjects, 20% values, 45% traits) and returns Top-5", () => {
  const catalog = teenCareerCatalog(TEEN_CAREER_CATALOG_ENT_V9, "ru");

  // Build a strong Software Developer (p016) user profile:
  // analytical-interest(6), data-systemizing(5), innovativeness(4), persistence(3), composure(2), autonomy(1)
  const totals = Object.fromEntries(TEEN_TRAIT_IDS.map((id) => [id, -5])) as TeenStage1Totals;
  totals["analytical-interest"] = 12;
  totals["data-systemizing"] = 11;
  totals.innovativeness = 10;
  totals.persistence = 9;
  totals.composure = 8;
  totals.autonomy = 7;
  totals.curiosity = 6;
  totals["technical-interest"] = 5;
  totals["strategic-thinking"] = 4;
  totals.discipline = 3;

  const onboarding: TeenOnboarding = {
    valueRanking: [
      "income",
      "growth",
      "value-autonomy",
      "stability",
      "work-life-balance",
      "social-impact",
      "creative-freedom",
      "status",
    ],
    subjects: ["math", "informatics", "english"],
  };

  const ranked = scoreTeenCareersEntV9(totals, catalog, onboarding);
  assert.equal(ranked.length, 67);

  const top5 = topTeenCareers(totals, catalog, onboarding, 5, TEEN_CAREER_MATCHING_ENT_V9);
  assert.equal(top5.length, 5);
  assert.equal(top5[0]!.professionId, "p016"); // Разработчик программного обеспечения

  // Verify exact decomposition for #1 (p016):
  // S_subjects = 1.0 -> subjectBonus = 0.35
  // S_values = 1.0 -> valueBonus = 0.20
  // S_traits = 19.6 / 21 -> traitScore = 0.45 * (19.6 / 21) = 0.42
  // Total = 0.35 + 0.20 + 0.42 = 0.97 (97%)
  assert.equal(top5[0]!.subjectBonus, TEEN_ENT_V9_WEIGHT_SUBJECTS * 1.0);
  assert.equal(top5[0]!.valueBonus, TEEN_ENT_V9_WEIGHT_VALUES * 1.0);
  assert.equal(top5[0]!.traitScore, Math.round(TEEN_ENT_V9_WEIGHT_TRAITS * (19.6 / 21) * 1e6) / 1e6);
  assert.equal(top5[0]!.totalScore, 0.97);

  // Verify teenCareerRanking integration
  const runtimeRanked = teenCareerRanking(
    totals,
    onboarding,
    TEEN_CAREER_CATALOG_ENT_V9,
    TEEN_CAREER_MATCHING_ENT_V9,
  );
  assert.equal(runtimeRanked.length, 67);
  assert.equal(runtimeRanked[0]!.professionId, "p016");
  assert.equal(runtimeRanked[0]!.matchScore, 0.97);
  assert.deepEqual(
    runtimeRanked.map((r) => r.professionId),
    scoreTeenCareers(totals, catalog, onboarding, TEEN_CAREER_MATCHING_ENT_V9).map((r) => r.professionId),
  );

  // Ensure all scores are in [0, 1] and sorted descending
  for (let i = 0; i < ranked.length; i += 1) {
    const entry = ranked[i]!;
    assert.ok(entry.totalScore >= 0 && entry.totalScore <= 1, `totalScore in [0,1] for ${entry.professionId}`);
    if (i > 0) {
      assert.ok(ranked[i - 1]!.totalScore >= entry.totalScore, "sorted descending");
    }
  }
});

test("ENT v9 report passes PDF payload validation in both RU and KK", async () => {
  const { teenRuntimeContent } = await import("@/lib/t-skills/teen/runtime");
  const { buildTeenReport } = await import("@/lib/t-skills/teen/report");
  const { validateTeenReportPayload } = await import("@/lib/teen-pdf");
  const { TEEN_ENT_V9_VERSION_IDS, TEEN_V5_VERSION_IDS } = await import("@/lib/t-skills/teen/taxonomy");

  const totals = Object.fromEntries(TEEN_TRAIT_IDS.map((id, i) => [id, 12 - i])) as TeenStage1Totals;
  const onboarding: TeenOnboarding = {
    valueRanking: [
      "income",
      "growth",
      "value-autonomy",
      "stability",
      "work-life-balance",
      "social-impact",
      "creative-freedom",
      "status",
    ],
    subjects: ["math", "informatics", "english"],
  };

  for (const locale of ["ru", "kk"] as const) {
    const content = teenRuntimeContent(locale, TEEN_V5_VERSION_IDS.assessment);
    const catalog = teenCareerCatalog(TEEN_CAREER_CATALOG_ENT_V9, locale);
    const ranked = scoreTeenCareers(totals, catalog, onboarding, TEEN_CAREER_MATCHING_ENT_V9);
    const report = buildTeenReport(
      { ...content, professions: [...catalog] },
      totals,
      ranked,
      onboarding,
      5,
      5,
      TEEN_ENT_V9_VERSION_IDS,
    );
    assert.doesNotThrow(() => validateTeenReportPayload(report, locale), `PDF validation for ${locale}`);
  }
});
