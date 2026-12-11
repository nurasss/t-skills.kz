import assert from "node:assert/strict";
import { test } from "node:test";

import { constantTimeTokenEqual, isLocalAuthEnvironment, safeReturnTo, shouldUseSecureSessionCookie } from "@/lib/auth-utils";
import { buildAuthActionUrl } from "@/lib/auth-links";
import { hashPasswordProof, passwordHashPolicy, validatePassword, verifyCredential } from "@/lib/password";
import { derivePasswordProof, PASSWORD_PROOF_ITERATIONS } from "@/lib/password-proof";

const EMAIL = "Student@T-Skills.kz";
const PASSWORD = "correct horse battery staple";

test("client password proof uses 600k PBKDF2, is salted by normalized e-mail and is deterministic", async () => {
  assert.equal(PASSWORD_PROOF_ITERATIONS, 600_000);
  assert.equal(passwordHashPolicy.clientIterations, 600_000);
  const proof = await derivePasswordProof(EMAIL, PASSWORD);
  assert.match(proof, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(await derivePasswordProof(" student@t-skills.kz ", PASSWORD), proof);
  assert.notEqual(await derivePasswordProof("other@t-skills.kz", PASSWORD), proof);
  assert.notEqual(await derivePasswordProof(EMAIL, "another long password"), proof);
});

test("server stores a salted digest of the proof and verifies it cheaply", async () => {
  const proof = await derivePasswordProof(EMAIL, PASSWORD);
  const encoded = await hashPasswordProof(proof);
  assert.equal(passwordHashPolicy.algorithm, "proof-sha256");
  assert.match(encoded, /^proof-sha256\$v1\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{43}$/);
  assert.notEqual(await hashPasswordProof(proof), encoded, "random server salt per hash");
  assert.deepEqual(await verifyCredential({ password: PASSWORD, proof }, encoded), { valid: true, upgrade: false });
  const wrongProof = await derivePasswordProof(EMAIL, "wrong password value");
  assert.deepEqual(await verifyCredential({ password: PASSWORD, proof: wrongProof }, encoded), { valid: false, upgrade: false });
  assert.deepEqual(await verifyCredential({ password: PASSWORD, proof }, "not-a-password-hash"), { valid: false, upgrade: false });
  assert.deepEqual(await verifyCredential({ password: PASSWORD, proof }, null), { valid: false, upgrade: false });
  await assert.rejects(() => hashPasswordProof("not-a-proof"), /PASSWORD_PROOF_INVALID/);
  assert.equal(validatePassword("short"), "Пароль должен содержать минимум 12 символов.");
  assert.equal(validatePassword(PASSWORD), null);
});

test("legacy server-side PBKDF2 hashes still verify and are flagged for upgrade", async () => {
  const salt = new Uint8Array(16).fill(7);
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(PASSWORD), { name: "PBKDF2" }, false, ["deriveBits"]);
  const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations: 100_000, hash: "SHA-256" }, material, 256));
  const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
  const legacy = `pbkdf2-sha256$v1$100000$${b64(salt)}$${b64(bits)}`;
  const proof = await derivePasswordProof(EMAIL, PASSWORD);
  assert.deepEqual(await verifyCredential({ password: PASSWORD, proof }, legacy), { valid: true, upgrade: true });
  assert.deepEqual(await verifyCredential({ password: "wrong password value", proof }, legacy), { valid: false, upgrade: false });
  assert.deepEqual(await verifyCredential({ password: PASSWORD, proof: "bad" }, legacy), { valid: false, upgrade: false });
  assert.deepEqual(await verifyCredential({ password: PASSWORD, proof }, legacy.replace("$100000$", "$50000$")), { valid: false, upgrade: false });
});

test("VPS-era 600k hashes ask for a password reset on Workers instead of failing silently", async () => {
  const proof = await derivePasswordProof(EMAIL, PASSWORD);
  const vpsHash = `pbkdf2-sha256$v1$600000$${"A".repeat(22)}$${"B".repeat(43)}`;
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { value: { userAgent: "Cloudflare-Workers" }, configurable: true });
  try {
    assert.deepEqual(await verifyCredential({ password: PASSWORD, proof }, vpsHash), { valid: false, upgrade: false, resetRequired: true });
  } finally {
    if (original) Object.defineProperty(globalThis, "navigator", original);
  }
});

test("redirect targets remain same-origin and token comparisons are length-safe", () => {
  assert.equal(safeReturnTo("/account?tab=reports#latest"), "/account?tab=reports#latest");
  assert.equal(safeReturnTo("https://evil.example/steal"), "/account");
  assert.equal(safeReturnTo("/\\\\evil.example"), "/account");
  assert.equal(safeReturnTo("//evil.example"), "/account");
  assert.equal(constantTimeTokenEqual("same-token", "same-token"), true);
  assert.equal(constantTimeTokenEqual("same-token", "different"), false);
  assert.equal(constantTimeTokenEqual("same-token", null), false);
});

test("development preview identities fail closed when app/runtime environment markers disagree", () => {
  assert.equal(isLocalAuthEnvironment({ ORBITA_ENV: "development" }), true);
  assert.equal(isLocalAuthEnvironment({ APP_ENV: "test", ORBITA_ENV: "local" }), true);
  assert.equal(isLocalAuthEnvironment({ APP_ENV: "production", ORBITA_ENV: "development" }), false);
  assert.equal(isLocalAuthEnvironment({ APP_ENV: "development", ORBITA_ENV: "production" }), false);
  assert.equal(isLocalAuthEnvironment({ APP_ENV: "production" }), false);
  assert.equal(isLocalAuthEnvironment({}), false);
  assert.equal(shouldUseSecureSessionCookie({ APP_ENV: "development" }, "http://127.0.0.1:3000"), false);
  assert.equal(shouldUseSecureSessionCookie({ APP_ENV: "development" }, "https://local.example.test"), true);
  assert.equal(shouldUseSecureSessionCookie({ APP_ENV: "production" }, "http://app.internal"), true);
  assert.equal(shouldUseSecureSessionCookie({ APP_ENV: "development", ORBITA_ENV: "production" }, "http://app.internal"), true);
  assert.equal(shouldUseSecureSessionCookie({}, "http://app.internal"), true);
});

test("one-time auth links keep tokens in the fragment", () => {
  const link = new URL(buildAuthActionUrl("https://orbita.example", "verify", "token_abc"));
  assert.equal(link.pathname, "/auth");
  assert.equal(link.search, "?mode=verify");
  assert.equal(link.hash, "#token=token_abc");

  const invite = new URL(buildAuthActionUrl("https://orbita.example", "register", "invite_abc"));
  assert.equal(invite.hash, "#invite_token=invite_abc");
});
