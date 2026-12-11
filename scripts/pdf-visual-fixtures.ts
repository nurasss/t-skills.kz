import { mkdir, readFile, writeFile } from "node:fs/promises";

import { buildReport, scoreAssessment } from "@/lib/assessment-engine";
import { buildReportPdf } from "@/lib/pdf-generator";
import { responsesForRecipe } from "@/tests/scoring-fixtures";

const fixtures = [
  { name: "analytical", recipe: { kind: "domain", domainIndex: 0 } as const },
  { name: "execution", recipe: { kind: "domain", domainIndex: 2 } as const },
  { name: "balanced-long-text", recipe: { kind: "balanced" } as const, long: true },
  { name: "low-confidence", recipe: { kind: "contradictory-low-confidence" } as const },
];

// The generator runs in the browser with /fonts URLs; here we pass the same TTFs as bytes.
const fonts = {
  sans: new Uint8Array(await readFile("public/fonts/Roboto_400Regular.ttf")),
  sansBold: new Uint8Array(await readFile("public/fonts/Roboto_700Bold.ttf")),
  serif: new Uint8Array(await readFile("public/fonts/Lora_400Regular.ttf")),
};

const outputDirectory = process.env.ORBITA_PDF_FIXTURE_DIR ?? "output/pdf";
await mkdir(outputDirectory, { recursive: true });
for (const fixture of fixtures) {
  const profile = scoreAssessment(responsesForRecipe(fixture.recipe));
  const report = buildReport(profile);
  if (fixture.long) {
    report.executiveSummary = `${report.executiveSummary} ${report.executiveSummary} ${report.executiveSummary}`;
    report.stressAndBlindSpots = `${report.stressAndBlindSpots} ${report.stressAndBlindSpots}`;
  }
  const bytes = await buildReportPdf(profile, report, "ru", fonts);
  await writeFile(`${outputDirectory}/t-skills-${fixture.name}.pdf`, bytes);
  console.log(`PDF_FIXTURE=${fixture.name} top5=${profile.traits.slice(0, 5).map((trait) => trait.code).join(",")}`);
}
