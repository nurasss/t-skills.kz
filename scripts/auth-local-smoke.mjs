// Local end-to-end check of registration, e-mail verification and password
// reset against the built Worker (`npm run build` first), including the
// pre-registration account takeover the verification flow must prevent.
//
//   node scripts/auth-local-smoke.mjs
//
// E-mails are not sent: EMAIL_PROVIDER=log (local development only) prints
// each one-time link to the Worker log, which this script reads.
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { pbkdf2Sync } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const root = process.cwd();
const port = Number(process.env.AUTH_SMOKE_PORT ?? 8791);
const baseUrl = `http://127.0.0.1:${port}`;
const configPath = "dist/server/wrangler.json";
const stateDir = `.wrangler/auth-smoke-${Date.now()}`;
const run = Date.now().toString(36);

const checks = [];
function assert(condition, message) {
  if (!condition) throw new Error(`AUTH_SMOKE_FAILED: ${message}`);
  checks.push(message);
}

function wrangler(args) {
  return execFileSync(process.execPath, ["--import", "./scripts/sites-env.mjs", "./node_modules/wrangler/bin/wrangler.js", ...args], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

const migrationsFile = join(mkdtempSync(join(tmpdir(), "auth-smoke-")), "migrations.sql");
writeFileSync(migrationsFile, readdirSync("drizzle").filter((f) => /^\d+_.*\.sql$/.test(f)).sort().map((f) => readFileSync(`drizzle/${f}`, "utf8")).join("\n"));
wrangler(["d1", "execute", "DB", "--local", "--config", configPath, "--persist-to", stateDir, "--file", migrationsFile]);

let output = "";
const vars = {
  APP_ENV: "development", ORBITA_ENV: "development", LEGAL_DOCUMENTS_APPROVED: "false",
  PUBLIC_SIGNUP_ENABLED: "true", REGISTRATION_MODE: "hybrid", AUTH_PROVIDER: "app-password",
  EMAIL_PROVIDER: "log", AUTH_RATE_LIMIT_SECRET: "auth-smoke-rate", PDF_SIGNING_SECRET: "auth-smoke-signing",
  ORBITA_INTERNAL_TOKEN: "auth-smoke-internal", AI_ENABLED: "false",
};
const server = spawn(process.execPath, [
  "--import", "./scripts/sites-env.mjs", "./node_modules/wrangler/bin/wrangler.js", "dev", "--config", configPath,
  "--local", "--persist-to", stateDir, "--ip", "127.0.0.1", "--inspector-port", "0", "--port", String(port),
  ...Object.entries(vars).flatMap(([key, value]) => ["--var", `${key}:${value}`]),
], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
server.stdout.on("data", (chunk) => { output += chunk; });
server.stderr.on("data", (chunk) => { output += chunk; });

/** Minimal browser: its own cookie jar and CSRF token. */
function browser() {
  const jar = new Map();
  async function call(path, { method = "GET", body } = {}) {
    if (method !== "GET" && !jar.has("orbita_csrf")) await call("/api/auth/csrf");
    const headers = { origin: baseUrl, cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (jar.has("orbita_csrf")) headers["x-csrf-token"] = jar.get("orbita_csrf");
    const response = await fetch(`${baseUrl}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: "manual" });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair, ...attrs] = cookie.split(";");
      const [name, value] = [pair.slice(0, pair.indexOf("=")).trim(), pair.slice(pair.indexOf("=") + 1).trim()];
      if (!value || attrs.some((a) => /max-age=0\b/i.test(a.trim()))) jar.delete(name); else jar.set(name, value);
    }
    const text = await response.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: response.status, body: json };
  }
  return { call, jar };
}

function proof(email, password) {
  const salt = `t-skills/password-proof/v1:${email.trim().toLowerCase()}`;
  return pbkdf2Sync(password, salt, 600_000, 32, "sha256").toString("base64url");
}

async function register(client, email, password) {
  return client.call("/api/auth/register", { method: "POST", body: { email, password, password_confirmation: password, password_proof: proof(email, password), terms_consent: true, privacy_consent: true } });
}

async function login(client, email, password) {
  return client.call("/api/auth/login", { method: "POST", body: { email, password, password_proof: proof(email, password) } });
}

/** Newest one-time link of the given kind sent to `email` since `since` (log offset). */
async function linkFor(email, kind, since) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const lines = output.slice(since).split("\n").filter((line) => line.includes("LOCAL_EMAIL "));
    for (const line of lines.reverse()) {
      const mail = JSON.parse(line.slice(line.indexOf("LOCAL_EMAIL ") + 12).trim());
      const url = new URL(mail.action_url);
      if (mail.to === email && url.searchParams.get("mode") === kind) return new URLSearchParams(url.hash.slice(1)).get("token");
    }
    await delay(250);
  }
  throw new Error(`AUTH_SMOKE_FAILED: no ${kind} e-mail for ${email}\n${output.slice(-2000)}`);
}

try {
  for (let attempt = 0; ; attempt += 1) {
    try { if ((await fetch(`${baseUrl}/api/health`)).status < 500) break; } catch { /* starting */ }
    if (attempt > 90) throw new Error(`AUTH_SMOKE_SERVER_TIMEOUT\n${output.slice(-3000)}`);
    await delay(500);
  }

  const page = await browser().call("/auth");
  assert(page.status === 200 && !JSON.stringify(page.body ?? "").includes("google") && !(await (await fetch(`${baseUrl}/auth`)).text()).includes("/api/auth/google/start"), "without Google settings the sign-in page has no Google button");
  assert((await fetch(`${baseUrl}/api/auth/google/start`, { redirect: "manual" })).status === 404, "Google start is 404 while Google sign-in is off");

  // A. Normal sign-up: the link opened in the registering browser signs in.
  {
    const email = `owner-${run}@smoke.test`;
    const user = browser();
    const mark = output.length;
    const registered = await register(user, email, "owner password 123");
    assert(registered.status === 202 && user.jar.has("orbita_verify"), "registration answers 202 and binds the link to this browser");
    const token = await linkFor(email, "verify", mark);
    const verified = await user.call("/api/auth/verify-email", { method: "POST", body: { token } });
    assert(verified.status === 200 && verified.body?.redirect_to === "/account" && user.jar.has("orbita_session"), "link in the registering browser verifies and signs in");
    assert(!user.jar.has("orbita_verify"), "binding cookie is cleared after use");
    const again = await login(browser(), email, "owner password 123");
    assert(again.status === 200, "owner can log in with the chosen password");
  }

  // B. Pre-registration takeover: an attacker registers someone else's
  // address; the owner opens the unsolicited link elsewhere.
  {
    const email = `victim-${run}@smoke.test`;
    const attacker = browser();
    const mark = output.length;
    await register(attacker, email, "attacker password 1");
    const token = await linkFor(email, "verify", mark);
    const owner = browser();
    const verified = await owner.call("/api/auth/verify-email", { method: "POST", body: { token } });
    assert(verified.status === 200 && verified.body?.password_reset_required === true && /^\/auth\?mode=reset&verified=1#token=/.test(verified.body?.redirect_to ?? ""), "link opened in another browser verifies but asks for a new password");
    assert(!owner.jar.has("orbita_session"), "no session is issued outside the registering browser");
    const attackerLogin = await login(browser(), email, "attacker password 1");
    assert(attackerLogin.status === 401, "the attacker's password no longer works after verification");
    const resetToken = decodeURIComponent(verified.body.redirect_to.split("#token=")[1]);
    const reset = await owner.call("/api/auth/reset-password", { method: "POST", body: { token: resetToken, email, password: "owner new password 1", password_confirmation: "owner new password 1", password_proof: proof(email, "owner new password 1") } });
    assert(reset.status === 200, "mailbox owner sets a new password with the issued reset link");
    assert((await login(browser(), email, "owner new password 1")).status === 200, "owner logs in with the new password");
    assert((await login(browser(), email, "attacker password 1")).status === 401, "attacker stays locked out");
  }

  // C. Race: the attacker re-registers after the owner, before the owner
  // clicks. The owner's earlier link must stop working.
  {
    const email = `race-${run}@smoke.test`;
    const owner = browser();
    const attacker = browser();
    let mark = output.length;
    await register(owner, email, "owner race password");
    const ownerToken = await linkFor(email, "verify", mark);
    mark = output.length;
    await register(attacker, email, "attacker race pass");
    const attackerToken = await linkFor(email, "verify", mark);
    const stale = await owner.call("/api/auth/verify-email", { method: "POST", body: { token: ownerToken } });
    assert(stale.status === 422, "re-registration invalidates the earlier verification link");
    const fresh = await owner.call("/api/auth/verify-email", { method: "POST", body: { token: attackerToken } });
    assert(fresh.status === 200 && fresh.body?.password_reset_required === true && !owner.jar.has("orbita_session"), "the newer link (attacker's registration) never signs the owner into the attacker's password");
    assert((await login(browser(), email, "attacker race pass")).status === 401, "the attacker's password is discarded");
  }

  // D. Verified accounts cannot be re-registered over.
  {
    const email = `owner-${run}@smoke.test`;
    const attacker = browser();
    const result = await register(attacker, email, "attacker overwrite 1");
    assert(result.status === 202 && !attacker.jar.has("orbita_verify"), "registering a verified address changes nothing");
    assert((await login(browser(), email, "owner password 123")).status === 200, "verified owner's password is untouched");
  }

  for (const check of checks) console.log(`ok - ${check}`);
  console.log(`AUTH_LOCAL_SMOKE=PASS checks=${checks.length}`);
} catch (error) {
  for (const check of checks) console.log(`ok - ${check}`);
  console.error(error instanceof Error ? error.message : error);
  console.error(output.slice(-3000));
  process.exitCode = 1;
} finally {
  server.kill("SIGTERM");
}
