// Local end-to-end check of "Sign in with Google" against the built Worker
// (`npm run build` first). A fake Google (authorize/token/JWKS) runs in this
// process and signs ID tokens with a throw-away RSA key; the Worker accepts
// it only because GOOGLE_OAUTH_TEST_BASE is honoured in local development.
//
//   node scripts/google-local-smoke.mjs
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { createHash, createSign, generateKeyPairSync, pbkdf2Sync, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const root = process.cwd();
const port = Number(process.env.GOOGLE_SMOKE_PORT ?? 8792);
const fakePort = port + 1;
const baseUrl = `http://127.0.0.1:${port}`;
const fakeBase = `http://127.0.0.1:${fakePort}`;
const configPath = "dist/server/wrangler.json";
const stateDir = `.wrangler/google-smoke-${Date.now()}`;
const run = Date.now().toString(36);
const CLIENT_ID = "smoke-client.apps.googleusercontent.com";
const CLIENT_SECRET = "smoke-secret";

const checks = [];
function assert(condition, message) {
  if (!condition) throw new Error(`GOOGLE_SMOKE_FAILED: ${message}`);
  checks.push(message);
}

// ---- fake Google -----------------------------------------------------------
const signingKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
const otherKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
const KID = "smoke-key-1";
const jwk = { ...signingKey.publicKey.export({ format: "jwk" }), kid: KID, alg: "RS256", use: "sig" };
const b64u = (value) => Buffer.from(value).toString("base64url");
function signJwt(claims, key = signingKey.privateKey) {
  const head = b64u(JSON.stringify({ alg: "RS256", kid: KID, typ: "JWT" }));
  const body = b64u(JSON.stringify(claims));
  const signature = createSign("RSA-SHA256").update(`${head}.${body}`).sign(key).toString("base64url");
  return `${head}.${body}.${signature}`;
}
/** code -> { challenge, claims, key } */
const codes = new Map();
const fake = createServer((req, res) => {
  const url = new URL(req.url, fakeBase);
  if (url.pathname === "/jwks") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ keys: [jwk] }));
  }
  if (url.pathname === "/token" && req.method === "POST") {
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      const form = new URLSearchParams(raw);
      const entry = codes.get(form.get("code"));
      codes.delete(form.get("code"));
      const verifierOk = entry && createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url") === entry.challenge;
      if (!entry || !verifierOk || form.get("client_secret") !== CLIENT_SECRET || form.get("client_id") !== CLIENT_ID || form.get("grant_type") !== "authorization_code") {
        res.writeHead(400, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ error: "invalid_grant" }));
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ access_token: "unused", id_token: signJwt(entry.claims, entry.key) }));
    });
    return;
  }
  res.writeHead(404);
  res.end();
});
await new Promise((resolve) => fake.listen(fakePort, "127.0.0.1", resolve));

// ---- local Worker ----------------------------------------------------------
function wrangler(args) {
  return execFileSync(process.execPath, ["--import", "./scripts/sites-env.mjs", "./node_modules/wrangler/bin/wrangler.js", ...args], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}
const migrationsFile = join(mkdtempSync(join(tmpdir(), "google-smoke-")), "migrations.sql");
writeFileSync(migrationsFile, readdirSync("drizzle").filter((f) => /^\d+_.*\.sql$/.test(f)).sort().map((f) => readFileSync(`drizzle/${f}`, "utf8")).join("\n"));
wrangler(["d1", "execute", "DB", "--local", "--config", configPath, "--persist-to", stateDir, "--file", migrationsFile]);
function d1(command) {
  const out = wrangler(["d1", "execute", "DB", "--local", "--config", configPath, "--persist-to", stateDir, "--json", "--command", command]);
  return JSON.parse(out.slice(out.indexOf("[")))[0].results;
}

let output = "";
const vars = {
  APP_ENV: "development", ORBITA_ENV: "development", LEGAL_DOCUMENTS_APPROVED: "false",
  PUBLIC_SIGNUP_ENABLED: "true", REGISTRATION_MODE: "hybrid", AUTH_PROVIDER: "app-password",
  EMAIL_PROVIDER: "log", AUTH_RATE_LIMIT_SECRET: "google-smoke-rate", PDF_SIGNING_SECRET: "google-smoke-signing",
  ORBITA_INTERNAL_TOKEN: "google-smoke-internal", AI_ENABLED: "false",
  GOOGLE_LOGIN_ENABLED: "true", GOOGLE_CLIENT_ID: CLIENT_ID, GOOGLE_CLIENT_SECRET: CLIENT_SECRET, GOOGLE_OAUTH_TEST_BASE: fakeBase,
};
const server = spawn(process.execPath, [
  "--import", "./scripts/sites-env.mjs", "./node_modules/wrangler/bin/wrangler.js", "dev", "--config", configPath,
  "--local", "--persist-to", stateDir, "--ip", "127.0.0.1", "--inspector-port", "0", "--port", String(port),
  ...Object.entries(vars).flatMap(([key, value]) => ["--var", `${key}:${value}`]),
], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
server.stdout.on("data", (chunk) => { output += chunk; });
server.stderr.on("data", (chunk) => { output += chunk; });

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
      const name = pair.slice(0, pair.indexOf("=")).trim();
      const value = pair.slice(pair.indexOf("=") + 1).trim();
      if (!value || attrs.some((a) => /max-age=0\b/i.test(a.trim()))) jar.delete(name); else jar.set(name, value);
    }
    const text = await response.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: response.status, body: json, text, location: response.headers.get("location") };
  }
  return { call, jar };
}

const proof = (email, password) => pbkdf2Sync(password, `t-skills/password-proof/v1:${email.trim().toLowerCase()}`, 600_000, 32, "sha256").toString("base64url");
const passwordLogin = (client, email, password) => client.call("/api/auth/login", { method: "POST", body: { email, password, password_proof: proof(email, password) } });

/**
 * Runs the whole browser round trip. `claims` overrides the ID token claims;
 * `key` signs with another key; `tamperState` sends a wrong state back.
 */
async function googleLogin(client, { sub, email, consent = false, claims = {}, key, tamperState = false, callbackClient }) {
  const start = await client.call(`/api/auth/google/start?return_to=%2Faccount${consent ? "&consent=1" : ""}`);
  if (start.status !== 302 || !start.location?.startsWith(`${fakeBase}/authorize`)) throw new Error(`GOOGLE_SMOKE_FAILED: start did not redirect to Google (${start.status} ${start.location})`);
  const authorize = new URL(start.location);
  const code = randomBytes(16).toString("hex");
  const now = Math.floor(Date.now() / 1000);
  codes.set(code, {
    challenge: authorize.searchParams.get("code_challenge"),
    key: key ?? signingKey.privateKey,
    claims: { iss: fakeBase, aud: CLIENT_ID, sub, email, email_verified: true, nonce: authorize.searchParams.get("nonce"), iat: now, exp: now + 3600, ...claims },
  });
  const state = tamperState ? "forged-state" : authorize.searchParams.get("state");
  const callback = await (callbackClient ?? client).call(`/api/auth/google/callback?code=${code}&state=${encodeURIComponent(state)}`);
  return { start, authorize, callback };
}
const errorOf = (callback) => new URL(callback.location ?? "http://x/").searchParams.get("google_error");

try {
  for (let attempt = 0; ; attempt += 1) {
    try { if ((await fetch(`${baseUrl}/api/health`)).status < 500) break; } catch { /* starting */ }
    if (attempt > 90) throw new Error(`GOOGLE_SMOKE_SERVER_TIMEOUT\n${output.slice(-3000)}`);
    await delay(500);
  }

  const page = await browser().call("/auth");
  assert(page.status === 200 && page.text.includes("/api/auth/google/start"), "the sign-in page shows the Google button when enabled");

  // 1. Start: PKCE, nonce, state and minimal scopes.
  {
    const client = browser();
    const start = await client.call("/api/auth/google/start?return_to=%2Faccount");
    const authorize = new URL(start.location);
    assert(authorize.searchParams.get("scope") === "openid email" && authorize.searchParams.get("code_challenge_method") === "S256" && authorize.searchParams.get("nonce") && authorize.searchParams.get("state"), "start requests only openid email, with PKCE, nonce and state");
    assert(authorize.searchParams.get("redirect_uri") === `${baseUrl}/api/auth/google/callback` && authorize.searchParams.get("client_id") === CLIENT_ID, "redirect_uri and client_id are correct");
    assert(client.jar.has("orbita_google"), "the flow state is kept in an HttpOnly cookie");
  }

  // 2. New user: consent is required to create an account.
  {
    const email = `new-${run}@gmail.test`;
    const client = browser();
    const noConsent = await googleLogin(client, { sub: `sub-new-${run}`, email });
    assert(errorOf(noConsent.callback) === "CONSENT_REQUIRED" && noConsent.callback.location.includes("mode=register") && !client.jar.has("orbita_session"), "a new Google user without consent is sent to accept the terms first");
    assert(d1(`SELECT count(*) AS n FROM users WHERE email = '${email}'`)[0].n === 0, "no account is created without consent");
    const withConsent = await googleLogin(client, { sub: `sub-new-${run}`, email, consent: true });
    assert(withConsent.callback.status === 302 && withConsent.callback.location === `${baseUrl}/account` && client.jar.has("orbita_session"), "with consent the account is created and signed in");
    const me = await client.call("/api/auth/me");
    assert(me.body?.authenticated === true && me.body.user.email === email, "the session belongs to the Google e-mail");
    const row = d1(`SELECT c.email_verified_at, c.password_algorithm, c.terms_accepted_at FROM users u JOIN auth_credentials c ON c.user_id = u.id WHERE u.email = '${email}'`)[0];
    assert(row.email_verified_at && row.password_algorithm === "disabled" && row.terms_accepted_at, "the account is verified, has no usable password and records consent");
    const again = await googleLogin(browser(), { sub: `sub-new-${run}`, email });
    assert(again.callback.location === `${baseUrl}/account`, "the same Google account signs in again without consent");
    const tokens = d1(`SELECT count(*) AS n FROM auth_identities WHERE subject = 'sub-new-${run}'`)[0].n;
    assert(tokens === 1, "exactly one identity row; no Google tokens are stored");
  }

  // 3. Existing verified password account: Google is linked, password unchanged.
  {
    const email = `owner-${run}@gmail.test`;
    const owner = browser();
    let mark = output.length;
    await owner.call("/api/auth/register", { method: "POST", body: { email, password: "owner password 123", password_confirmation: "owner password 123", password_proof: proof(email, "owner password 123"), terms_consent: true, privacy_consent: true } });
    let token = null;
    for (let i = 0; i < 40 && !token; i += 1) {
      const line = output.slice(mark).split("\n").find((l) => l.includes("LOCAL_EMAIL ") && l.includes(email));
      if (line) token = new URLSearchParams(new URL(JSON.parse(line.slice(line.indexOf("LOCAL_EMAIL ") + 12)).action_url).hash.slice(1)).get("token");
      else await delay(250);
    }
    await owner.call("/api/auth/verify-email", { method: "POST", body: { token } });
    const linked = await googleLogin(browser(), { sub: `sub-owner-${run}`, email });
    assert(linked.callback.location === `${baseUrl}/account`, "an existing verified account signs in with Google (no consent needed)");
    assert((await passwordLogin(browser(), email, "owner password 123")).status === 200, "the owner's password keeps working after linking Google");
  }

  // 4. Pre-registration takeover through Google.
  {
    const email = `victim-${run}@gmail.test`;
    const attacker = browser();
    await attacker.call("/api/auth/register", { method: "POST", body: { email, password: "attacker password 1", password_confirmation: "attacker password 1", password_proof: proof(email, "attacker password 1"), terms_consent: true, privacy_consent: true } });
    const victim = await googleLogin(browser(), { sub: `sub-victim-${run}`, email });
    assert(victim.callback.location === `${baseUrl}/account`, "the mailbox owner signs in with Google over an unverified registration");
    assert((await passwordLogin(browser(), email, "attacker password 1")).status === 401, "the password set by whoever registered first is discarded");
  }

  // 5. Rejections.
  {
    const email = `reject-${run}@gmail.test`;
    const unverified = await googleLogin(browser(), { sub: `sub-u-${run}`, email, consent: true, claims: { email_verified: false } });
    assert(errorOf(unverified.callback) === "GOOGLE_EMAIL_UNVERIFIED", "an unverified Google e-mail is refused");
    const forgedState = await googleLogin(browser(), { sub: `sub-s-${run}`, email, consent: true, tamperState: true });
    assert(errorOf(forgedState.callback) === "GOOGLE_STATE_INVALID", "a wrong state is refused");
    const otherBrowser = await googleLogin(browser(), { sub: `sub-o-${run}`, email, consent: true, callbackClient: browser() });
    assert(errorOf(otherBrowser.callback) === "GOOGLE_STATE_INVALID" && !otherBrowser.callback.location.includes("/account"), "a callback opened in another browser (login CSRF) is refused");
    const wrongNonce = await googleLogin(browser(), { sub: `sub-n-${run}`, email, consent: true, claims: { nonce: "other" } });
    assert(errorOf(wrongNonce.callback) === "GOOGLE_TOKEN_INVALID", "a token with another nonce is refused");
    const wrongAudience = await googleLogin(browser(), { sub: `sub-a-${run}`, email, consent: true, claims: { aud: "someone-else.apps.googleusercontent.com" } });
    assert(errorOf(wrongAudience.callback) === "GOOGLE_TOKEN_INVALID", "a token for another client is refused");
    const wrongIssuer = await googleLogin(browser(), { sub: `sub-i-${run}`, email, consent: true, claims: { iss: "https://evil.example" } });
    assert(errorOf(wrongIssuer.callback) === "GOOGLE_TOKEN_INVALID", "a token from another issuer is refused");
    const expired = await googleLogin(browser(), { sub: `sub-e-${run}`, email, consent: true, claims: { exp: Math.floor(Date.now() / 1000) - 3600 } });
    assert(errorOf(expired.callback) === "GOOGLE_TOKEN_INVALID", "an expired token is refused");
    const forgedSignature = await googleLogin(browser(), { sub: `sub-f-${run}`, email, consent: true, key: otherKey.privateKey });
    assert(errorOf(forgedSignature.callback) === "GOOGLE_TOKEN_INVALID", "a token with a forged signature is refused");
    assert(d1(`SELECT count(*) AS n FROM users WHERE email = '${email}'`)[0].n === 0, "no rejected attempt created an account");
  }

  for (const check of checks) console.log(`ok - ${check}`);
  console.log(`GOOGLE_LOCAL_SMOKE=PASS checks=${checks.length}`);
} catch (error) {
  for (const check of checks) console.log(`ok - ${check}`);
  console.error(error instanceof Error ? error.message : error);
  console.error(output.slice(-3000));
  process.exitCode = 1;
} finally {
  server.kill("SIGTERM");
  fake.close();
}
