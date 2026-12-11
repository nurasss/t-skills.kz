/**
 * Client-side password stretching ("server relief").
 *
 * Workers Free allows 10 ms of CPU per request, while PBKDF2-SHA256 even at
 * 100k iterations costs ~15 ms. So the browser runs the slow KDF (600k
 * iterations, the OWASP recommendation) and sends the resulting 256-bit
 * "proof"; the server stores only SHA-256(random salt || proof) — see
 * lib/password.ts. A leaked database still costs an attacker 600k PBKDF2
 * iterations per password guess and per user (the email is part of the salt,
 * so work cannot be shared across accounts).
 *
 * Isomorphic: uses only WebCrypto, so it also runs under Node for tests.
 */
export const PASSWORD_PROOF_ITERATIONS = 600_000;
export const PASSWORD_PROOF_PATTERN = /^[A-Za-z0-9_-]{43}$/;

function normalizeProofEmail(email: string) {
  return email.trim().toLowerCase();
}

function toBase64Url(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

/** Derives the base64url proof the auth API expects as `password_proof`. */
export async function derivePasswordProof(email: string, password: string, iterations = PASSWORD_PROOF_ITERATIONS) {
  const encoder = new TextEncoder();
  const material = await crypto.subtle.importKey("raw", encoder.encode(password) as BufferSource, { name: "PBKDF2" }, false, ["deriveBits"]);
  const salt = encoder.encode(`t-skills/password-proof/v1:${normalizeProofEmail(email)}`);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt: salt as BufferSource, iterations, hash: "SHA-256" }, material, 256);
  return toBase64Url(new Uint8Array(bits));
}
