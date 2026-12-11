import assert from "node:assert/strict";
import test from "node:test";

import { validateDeploymentConfig } from "../scripts/validate-deployment-config.mjs";

const LEGAL_KEYS = [
  "SUPPORT_CONTACT",
  "LEGAL_ENTITY_NAME",
  "LEGAL_CONTACT_ADDRESS",
  "LEGAL_CONTACT_PHONE",
  "LEGAL_JURISDICTION",
  "LEGAL_PROCESSING_PURPOSES",
  "LEGAL_DATA_CATEGORIES",
  "LEGAL_RETENTION_SCHEDULE",
  "LEGAL_PROCESSORS",
  "LEGAL_CROSS_BORDER_PROCESSING",
  "LEGAL_USER_RIGHTS",
  "LEGAL_SECURITY_SUMMARY",
  "LEGAL_RESEARCH_POLICY",
  "LEGAL_MARKETING_POLICY",
  "LEGAL_REFUND_POLICY",
  "LEGAL_COOKIE_POLICY",
];
const BASE_SECRETS = ["RESEND_API_KEY", "AUTH_RATE_LIMIT_SECRET", "PDF_SIGNING_SECRET", "ORBITA_INTERNAL_TOKEN"];

type Env = { name: string; vars: Record<string, string>; secrets: { required: string[] }; d1_databases: { binding: string; database_id: string }[]; r2_buckets: { binding: string; bucket_name: string }[] };

function environment(name: "staging" | "production"): Env {
  const vars: Record<string, string> = {
    APP_ENV: name === "staging" ? "staging" : "production-beta",
    ORBITA_ENV: name,
    APP_BASE_URL: name === "staging" ? "https://staging.t-skills.kz" : "https://t-skills.kz",
    AUTH_PROVIDER: "app-password",
    REGISTRATION_MODE: "hybrid",
    PUBLIC_SIGNUP_ENABLED: "true",
    PUBLIC_INDEXING_ENABLED: "false",
    PAYMENTS_ENABLED: "false",
    ENTITLEMENT_MODE: "beta-free",
    REPORT_PROVIDER: "approved-library",
    MERCURY_MODEL: "mercury-2.5",
    MERCURY_TIMEOUT_MS: "12000",
    MERCURY_MAX_RETRIES: "2",
    LEGAL_DOCUMENTS_APPROVED: name === "production" ? "true" : "false",
    AI_ENABLED: name === "staging" ? "true" : "false",
    ADAPTIVE_PROVIDER: name === "staging" ? "mercury" : "deterministic",
    EMAIL_FROM: "T-Skills <noreply@t-skills.kz>",
    SECURITY_CONTACT_EMAIL: "security@t-skills.kz",
  };
  return {
    name: `orbita-30-${name}`,
    vars,
    // Legal values may be supplied as secrets so they stay out of the repository.
    secrets: { required: [...BASE_SECRETS, ...LEGAL_KEYS] },
    d1_databases: [{ binding: "DB", database_id: name === "staging" ? "7b422314-c2a5-424a-8b66-464f9e63e02e" : "17655eda-ebd5-407d-a127-df1ad62fead5" }],
    r2_buckets: [{ binding: "BUCKET", bucket_name: `orbita30-${name}` }],
  };
}

function config(mutate?: (env: { staging: Env; production: Env }) => void) {
  const env = { staging: environment("staging"), production: environment("production") };
  mutate?.(env);
  return { env };
}

test("deployment config accepts open self-registration and secret-provided legal values", () => {
  assert.match(validateDeploymentConfig(config()), /production_signup=OPEN/);
  assert.match(
    validateDeploymentConfig(config((env) => { env.production.vars.PUBLIC_SIGNUP_ENABLED = "false"; })),
    /production_signup=INVITE/,
  );
});

test("deployment config rejects unsafe or incomplete environments", () => {
  const rejects = (mutate: (env: { staging: Env; production: Env }) => void, code: RegExp) =>
    assert.throws(() => validateDeploymentConfig(config(mutate)), code);

  rejects((env) => { env.production.vars.PUBLIC_SIGNUP_ENABLED = "yes"; }, /DEPLOY_CONFIG_UNSAFE_FLAG:production:PUBLIC_SIGNUP_ENABLED/);
  rejects((env) => { env.production.vars.ORBITA_ADMIN_USER_IDS = "admin@t-skills.kz"; }, /DEPLOY_CONFIG_SECRET_IN_VARS:production:ORBITA_ADMIN_USER_IDS/);
  rejects((env) => { delete env.production.vars.EMAIL_FROM; }, /DEPLOY_CONFIG_EMAIL_FROM_MISSING:production/);
  rejects((env) => { env.staging.vars.EMAIL_FROM = "noreply@example.com"; }, /DEPLOY_CONFIG_EMAIL_FROM_MISSING:staging/);
  rejects((env) => { env.production.secrets.required = env.production.secrets.required.filter((key) => key !== "RESEND_API_KEY"); }, /DEPLOY_CONFIG_SECRET_NOT_REQUIRED:production:RESEND_API_KEY/);
  rejects((env) => { env.production.secrets.required = env.production.secrets.required.filter((key) => key !== "LEGAL_REFUND_POLICY"); }, /DEPLOY_CONFIG_LEGAL_VALUE_MISSING:production:LEGAL_REFUND_POLICY/);
  rejects((env) => { env.production.vars.LEGAL_DOCUMENTS_APPROVED = "false"; }, /DEPLOY_CONFIG_LEGAL_APPROVAL_REQUIRED:production/);
  rejects((env) => { env.production.vars.PAYMENTS_ENABLED = "true"; }, /DEPLOY_CONFIG_UNSAFE_FLAG:production:PAYMENTS_ENABLED/);
  rejects((env) => { env.production.r2_buckets[0].bucket_name = "orbita30-staging"; }, /DEPLOY_CONFIG_SHARED_R2/);
});
