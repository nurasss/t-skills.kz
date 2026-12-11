import test from "node:test";
import assert from "node:assert/strict";

test("validateTeenReportPayload validates kk payload only with kk locale", async () => {
  const { validateTeenReportPayload } = await import("@/lib/teen-pdf");
  const { TEEN_VERSION_IDS, TEEN_TRAIT_IDS } = await import("@/lib/t-skills/teen/taxonomy");
  const { teenRuntimeContent } = await import("@/lib/t-skills/teen/runtime");
  const content = teenRuntimeContent("kk");
  const profession = content.professions[0]!;
  const report = {
    versions: { ...TEEN_VERSION_IDS },
    contentStatus: content.status,
    traits: TEEN_TRAIT_IDS.map((traitId, i) => ({
      traitId,
      name: content.traitNames[traitId],
      total: 10 - i,
      normalized: (10 - i) / 12,
    })),
    topTraits: [] as Array<{ traitId: string; name: string; total: number; normalized: number }>,
    careers: [{
      professionId: profession.id,
      title: profession.title,
      sphere: profession.sphere,
      klimovType: profession.klimovType,
      education: profession.education,
      description: profession.description,
      totalScore: 1,
      traitScore: 1,
      valueBonus: 0,
      subjectBonus: 0,
    }],
    topValues: [],
    subjects: [],
  };
  report.topTraits = report.traits.slice(0, 5);

  assert.throws(() => validateTeenReportPayload(report, "ru"), /TEEN_PDF:/);
  assert.doesNotThrow(() => validateTeenReportPayload(report, "kk"));
});

test("validatePdfGrantClaims accepts ru/kk/omitted locale and rejects invalid locale", async () => {
  const { validatePdfGrantClaims } = await import("@/lib/pdf-token-policy");
  const future = Math.floor(Date.now() / 1000) + 300;
  assert.deepEqual(validatePdfGrantClaims({ reportId: "r1", userId: "u1", expiresAt: future }), {
    reportId: "r1",
    userId: "u1",
    expiresAt: future,
  });
  assert.deepEqual(validatePdfGrantClaims({ reportId: "r1", userId: "u1", expiresAt: future, locale: "ru" }), {
    reportId: "r1",
    userId: "u1",
    expiresAt: future,
    locale: "ru",
  });
  assert.deepEqual(validatePdfGrantClaims({ reportId: "r1", userId: "u1", expiresAt: future, locale: "kk" }), {
    reportId: "r1",
    userId: "u1",
    expiresAt: future,
    locale: "kk",
  });
  assert.equal(validatePdfGrantClaims({ reportId: "r1", userId: "u1", expiresAt: future, locale: "en" }), null);
});
