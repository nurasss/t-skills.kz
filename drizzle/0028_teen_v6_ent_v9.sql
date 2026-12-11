-- Publish teen ENT v9 revision v6 for new sessions: same 75 balanced pairs
-- (t-skills-teen-items-v5) and graph-based trait scoring (teen-scoring-v3)
-- as v5, paired with the 67-profession ENT v9 catalog
-- (t-skills-teen-careers-ent-v9) and the v9 weighted career matching formula
-- (teen-career-matching-ent-v9: 35% subjects + 20% values + 45% traits).
-- Retires the previously published version for new users. Existing
-- assessments keep their own versions_json, answers, snapshots, reports and
-- PDFs. No rows besides assessment_versions are touched.
INSERT OR IGNORE INTO `assessment_versions`
  (`id`, `product_id`, `version`, `status`, `published_at`, `retired_at`, `scoring_version`, `content_version`, `career_model_version`, `report_version`, `adaptive_version`, `item_count`, `metadata_json`, `created_by`, `created_at`)
VALUES
  ('assessment_tskills_teen_v6', 't-skills', 't-skills-teen-v6', 'PUBLISHED', 1792346400000, NULL, 'teen-scoring-v3', 't-skills-teen-items-v5', 'teen-career-matching-ent-v9', 't-skills-teen-report-v2', 'teen-clarification-v1', 100, '{"legacy":false,"normStatus":"unvalidated","pairs":75,"clarifications":8,"wording":"corrected-2026-10","leftRightExposure":"balanced-3-3","scoring":"graph-ridge-ls","stage2Weight":1,"matching":"ent-v9-weighted","careers":67,"careerCatalog":"t-skills-teen-careers-ent-v9"}', NULL, 1792346400000);--> statement-breakpoint
UPDATE `assessment_versions`
SET `status` = 'RETIRED', `retired_at` = 1792346400000
WHERE `product_id` = 't-skills' AND `status` = 'PUBLISHED' AND `version` <> 't-skills-teen-v6';
