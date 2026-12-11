import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const PLACEHOLDER = /ТРЕБУЕТСЯ|REPLACE|PLACEHOLDER|example\.(?:com|org|net|test)|\.invalid/i;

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

const ALWAYS_REQUIRED_SECRETS = ["RESEND_API_KEY", "AUTH_RATE_LIMIT_SECRET", "PDF_SIGNING_SECRET", "ORBITA_INTERNAL_TOKEN"];

/** Values that must never be committed as plain vars (personal data / access control). */
const SECRET_ONLY_KEYS = ["ORBITA_ADMIN_USER_IDS", "BCC_MAC_KEY", "STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "GOOGLE_CLIENT_SECRET", ...ALWAYS_REQUIRED_SECRETS];

/**
 * A runtime value is "provided" when it is either a non-placeholder plain var or
 * declared in `secrets.required` (then wrangler refuses to deploy without it, and
 * its content stays out of the repository).
 */
function provided(environment, key) {
  const value = environment.vars?.[key];
  if (typeof value === "string" && value.trim()) return !PLACEHOLDER.test(value);
  return (environment.secrets?.required ?? []).includes(key);
}

const ALLOWED_BCC_GATEWAY_HOSTS = new Set(["3dsecure.bcc.kz", "test3ds.bcc.kz", "pay.bcc.kz"]);

/**
 * Payments stay off (beta-free) unless the environment carries a complete,
 * secret-backed provider setup. Returns "OFF" or "ON:<provider>".
 */
function validatePayments(name, environment) {
  const vars = environment.vars ?? {};
  const requiredSecrets = environment.secrets?.required ?? [];
  if (vars.PAYMENTS_ENABLED === "false") {
    if (vars.ENTITLEMENT_MODE !== "beta-free") throw new Error(`DEPLOY_CONFIG_UNSAFE_FLAG:${name}:ENTITLEMENT_MODE`);
    return "OFF";
  }
  if (vars.PAYMENTS_ENABLED !== "true") throw new Error(`DEPLOY_CONFIG_UNSAFE_FLAG:${name}:PAYMENTS_ENABLED`);
  if (vars.ENTITLEMENT_MODE !== "payment") throw new Error(`DEPLOY_CONFIG_UNSAFE_FLAG:${name}:ENTITLEMENT_MODE`);

  const provider = vars.PAYMENT_PROVIDER;
  const secretKeys = provider === "bcc" ? ["BCC_MAC_KEY", "BCC_TERMINAL_ID"] : provider === "stripe" ? ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"] : null;
  if (!secretKeys) throw new Error(`DEPLOY_CONFIG_PAYMENT_PROVIDER_INVALID:${name}`);
  for (const key of secretKeys) {
    if (key in vars) throw new Error(`DEPLOY_CONFIG_SECRET_IN_VARS:${name}:${key}`);
    if (!requiredSecrets.includes(key)) throw new Error(`DEPLOY_CONFIG_SECRET_NOT_REQUIRED:${name}:${key}`);
  }
  if (provider === "bcc") {
    if (!provided(environment, "BCC_MERCHANT_ID")) throw new Error(`DEPLOY_CONFIG_BCC_MERCHANT_MISSING:${name}`);
    const gateway = vars.BCC_GATEWAY_URL;
    if (gateway !== undefined) {
      let url;
      try { url = new URL(gateway); } catch { url = null; }
      if (!url || url.protocol !== "https:" || !ALLOWED_BCC_GATEWAY_HOSTS.has(url.hostname)) throw new Error(`DEPLOY_CONFIG_BCC_GATEWAY_INVALID:${name}`);
      // Live money must not go to the bank's test stand and vice versa.
      if (name === "production" && url.hostname === "test3ds.bcc.kz") throw new Error("DEPLOY_CONFIG_BCC_TEST_GATEWAY_IN_PRODUCTION");
    }
    if (vars.BCC_CURRENCY_FORMAT !== undefined && !["numeric", "alpha"].includes(vars.BCC_CURRENCY_FORMAT)) {
      throw new Error(`DEPLOY_CONFIG_UNSAFE_FLAG:${name}:BCC_CURRENCY_FORMAT`);
    }
  }
  return `ON:${provider}`;
}

export function validateDeploymentConfig(config) {
  const staging = config.env?.staging;
  const production = config.env?.production;
  if (!staging || !production) throw new Error("DEPLOY_CONFIG_MISSING_ENVIRONMENTS");

  const signup = {};
  const payments = {};
  for (const [name, environment] of [["staging", staging], ["production", production]]) {
    const database = environment.d1_databases?.find((item) => item.binding === "DB");
    const bucket = environment.r2_buckets?.find((item) => item.binding === "BUCKET");
    if (!database || !bucket) throw new Error(`DEPLOY_CONFIG_MISSING_BINDING:${name}`);
    if (/^00000000-0000-4000-8000-00000000000[12]$/.test(database.database_id)) {
      throw new Error(`DEPLOY_CONFIG_PLACEHOLDER_D1:${name}`);
    }
    const vars = environment.vars ?? {};
    const required = {
      AUTH_PROVIDER: "app-password",
      REGISTRATION_MODE: "hybrid",
      PUBLIC_INDEXING_ENABLED: "false",
      REPORT_PROVIDER: "approved-library",
      MERCURY_MODEL: "mercury-2.5",
      MERCURY_TIMEOUT_MS: "12000",
      MERCURY_MAX_RETRIES: "2",
    };
    for (const [key, value] of Object.entries(required)) {
      if (vars[key] !== value) throw new Error(`DEPLOY_CONFIG_UNSAFE_FLAG:${name}:${key}`);
    }
    payments[name] = validatePayments(name, environment);

    // Open self-registration is allowed, but must be an explicit boolean.
    if (vars.PUBLIC_SIGNUP_ENABLED !== "true" && vars.PUBLIC_SIGNUP_ENABLED !== "false") {
      throw new Error(`DEPLOY_CONFIG_UNSAFE_FLAG:${name}:PUBLIC_SIGNUP_ENABLED`);
    }
    signup[name] = vars.PUBLIC_SIGNUP_ENABLED === "true" ? "OPEN" : "INVITE";

    for (const key of SECRET_ONLY_KEYS) {
      if (key in vars) throw new Error(`DEPLOY_CONFIG_SECRET_IN_VARS:${name}:${key}`);
    }

    const expectedAppEnv = name === "staging" ? "staging" : "production-beta";
    if (vars.APP_ENV !== expectedAppEnv || vars.ORBITA_ENV !== name) {
      throw new Error(`DEPLOY_CONFIG_ENVIRONMENT_MISMATCH:${name}`);
    }
    if (!/^https:\/\//.test(vars.APP_BASE_URL ?? "")) throw new Error(`DEPLOY_CONFIG_APP_BASE_URL_MUST_BE_HTTPS:${name}`);

    const requiredSecrets = environment.secrets?.required ?? [];
    for (const secret of ALWAYS_REQUIRED_SECRETS) {
      if (!requiredSecrets.includes(secret)) throw new Error(`DEPLOY_CONFIG_SECRET_NOT_REQUIRED:${name}:${secret}`);
    }

    // Sign in with Google: off unless a client id and the secret are configured;
    // a fake provider endpoint never belongs in a deployed environment.
    if ("GOOGLE_OAUTH_TEST_BASE" in vars) throw new Error(`DEPLOY_CONFIG_UNSAFE_FLAG:${name}:GOOGLE_OAUTH_TEST_BASE`);
    if (vars.GOOGLE_LOGIN_ENABLED !== undefined && vars.GOOGLE_LOGIN_ENABLED !== "true" && vars.GOOGLE_LOGIN_ENABLED !== "false") {
      throw new Error(`DEPLOY_CONFIG_UNSAFE_FLAG:${name}:GOOGLE_LOGIN_ENABLED`);
    }
    if (vars.GOOGLE_LOGIN_ENABLED === "true") {
      if (!/^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(vars.GOOGLE_CLIENT_ID ?? "")) throw new Error(`DEPLOY_CONFIG_GOOGLE_CLIENT_ID_INVALID:${name}`);
      if (!requiredSecrets.includes("GOOGLE_CLIENT_SECRET")) throw new Error(`DEPLOY_CONFIG_SECRET_NOT_REQUIRED:${name}:GOOGLE_CLIENT_SECRET`);
    }

    // Registration, e-mail verification and password reset all depend on a sender.
    if (!provided(environment, "EMAIL_FROM")) throw new Error(`DEPLOY_CONFIG_EMAIL_FROM_MISSING:${name}`);
    if (!provided(environment, "SECURITY_CONTACT_EMAIL")) throw new Error(`DEPLOY_CONFIG_SECURITY_CONTACT_MISSING:${name}`);
    for (const key of LEGAL_KEYS) {
      if (!provided(environment, key)) throw new Error(`DEPLOY_CONFIG_LEGAL_VALUE_MISSING:${name}:${key}`);
    }

    // Production collects personal data (and, with open signup, from anyone):
    // the legal documents must be approved there.
    if (name === "production" && vars.LEGAL_DOCUMENTS_APPROVED !== "true") {
      throw new Error("DEPLOY_CONFIG_LEGAL_APPROVAL_REQUIRED:production");
    }
    if (name === "staging" && (vars.AI_ENABLED !== "true" || vars.ADAPTIVE_PROVIDER !== "mercury")) throw new Error("DEPLOY_CONFIG_STAGING_MERCURY_NOT_ENABLED");
    if (name === "production" && (vars.AI_ENABLED !== "false" || !["deterministic", "fallback"].includes(vars.ADAPTIVE_PROVIDER))) throw new Error("DEPLOY_CONFIG_PRODUCTION_MERCURY_MUST_REMAIN_OFF");
  }

  if (staging.name === production.name) throw new Error("DEPLOY_CONFIG_SHARED_WORKER");
  if (staging.d1_databases[0].database_id === production.d1_databases[0].database_id) throw new Error("DEPLOY_CONFIG_SHARED_D1");
  if (staging.r2_buckets[0].bucket_name === production.r2_buckets[0].bucket_name) throw new Error("DEPLOY_CONFIG_SHARED_R2");
  return `DEPLOYMENT_CONFIG=PASS isolated_workers=YES isolated_d1=YES isolated_r2=YES staging_payments=${payments.staging} production_payments=${payments.production} staging_mercury=ON production_mercury=OFF staging_signup=${signup.staging} production_signup=${signup.production}`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const config = JSON.parse(readFileSync("wrangler.jsonc", "utf8"));
  console.log(validateDeploymentConfig(config));
}
