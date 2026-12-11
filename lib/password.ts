import { PASSWORD_PROOF_ITERATIONS, PASSWORD_PROOF_PATTERN } from "@/lib/password-proof";

/**
 * Password storage.
 *
 * Current format (`proof-sha256$v1$<salt>$<hash>`): the browser stretches the
 * password with PBKDF2-SHA256 600k (lib/password-proof.ts) and the server stores
 * SHA-256(salt || proof). This keeps login under the Workers Free 10 ms CPU limit
 * without weakening offline-guessing cost.
 *
 * Legacy format (`pbkdf2-sha256$v1$<iterations>$<salt>$<hash>`): server-side
 * PBKDF2 of the plaintext. Still verified (once per user) and upgraded to the
 * current format on the next successful login.
 */
const PROOF_HASH_ALGORITHM = "proof-sha256";
const PROOF_HASH_VERSION = "v1";
export const PASSWORD_ALGORITHM_LABEL = `${PROOF_HASH_ALGORITHM}$${PROOF_HASH_VERSION}`;

/**
 * Stored instead of a hash when no password may be used: an e-mail verified
 * in another browser, or an account created through Google. It is not a
 * valid hash format, so every password login fails until the mailbox owner
 * sets a password through the reset flow.
 */
export const UNUSABLE_PASSWORD_HASH = "disabled$no-password";
export const UNUSABLE_PASSWORD_ALGORITHM = "disabled";

const LEGACY_HASH_ALGORITHM = "pbkdf2-sha256";
const LEGACY_HASH_VERSION = "v1";
const LEGACY_ITERATIONS_MIN = 100_000;
const LEGACY_ITERATIONS_MAX = 2_000_000;
// Cloudflare Workers' WebCrypto rejects PBKDF2 above 100k iterations.
const WORKERS_PBKDF2_MAX = 100_000;

const SALT_BYTES = 16;
const HASH_BYTES = 32;
const DUMMY_SALT = new Uint8Array(SALT_BYTES).fill(0x5a);
const DUMMY_HASH = new Uint8Array(HASH_BYTES).fill(0xa5);

const encoder = new TextEncoder();

function bytesToBase64Url(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function base64UrlToBytes(value: string) {
  const padded = value.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - (value.length % 4)) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function constantTimeEqual(left: Uint8Array, right: Uint8Array) {
  const length = Math.max(left.length, right.length);
  let difference = left.length ^ right.length;
  for (let index = 0; index < length; index += 1) {
    difference |= (left[index] ?? 0) ^ (right[index] ?? 0);
  }
  return difference === 0;
}

function isCloudflareWorkersRuntime() {
  return typeof navigator !== "undefined" && navigator.userAgent === "Cloudflare-Workers";
}

async function proofDigest(proof: string, salt: Uint8Array) {
  const proofBytes = encoder.encode(proof);
  const input = new Uint8Array(salt.length + proofBytes.length);
  input.set(salt);
  input.set(proofBytes, salt.length);
  return new Uint8Array(await crypto.subtle.digest("SHA-256", input as BufferSource));
}

async function legacyDerive(password: string, salt: Uint8Array, iterations: number) {
  const material = await crypto.subtle.importKey("raw", encoder.encode(password) as BufferSource, { name: "PBKDF2" }, false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: salt as BufferSource, iterations, hash: "SHA-256" },
    material,
    HASH_BYTES * 8,
  );
  return new Uint8Array(bits);
}

function parseHash(encodedHash: string | null | undefined) {
  if (!encodedHash) return null;
  const parts = encodedHash.split("$");
  try {
    if (parts.length === 4 && parts[0] === PROOF_HASH_ALGORITHM && parts[1] === PROOF_HASH_VERSION) {
      const salt = base64UrlToBytes(parts[2]);
      const hash = base64UrlToBytes(parts[3]);
      if (salt.length >= SALT_BYTES && hash.length === HASH_BYTES) return { kind: "proof" as const, salt, hash };
    }
    if (parts.length === 5 && parts[0] === LEGACY_HASH_ALGORITHM && parts[1] === LEGACY_HASH_VERSION) {
      const iterations = Number(parts[2]);
      const salt = base64UrlToBytes(parts[3]);
      const hash = base64UrlToBytes(parts[4]);
      if (Number.isInteger(iterations) && iterations >= LEGACY_ITERATIONS_MIN && iterations <= LEGACY_ITERATIONS_MAX && salt.length >= SALT_BYTES && hash.length === HASH_BYTES) {
        return { kind: "legacy" as const, iterations, salt, hash };
      }
    }
  } catch {
    // Malformed base64: treated as an unknown hash below.
  }
  return null;
}

export function validatePassword(password: string) {
  const byteLength = encoder.encode(password).byteLength;
  if (byteLength < 12) return "Пароль должен содержать минимум 12 символов.";
  if (byteLength > 128) return "Пароль не должен быть длиннее 128 байт.";
  return null;
}

function isValidPasswordProof(proof: string) {
  return PASSWORD_PROOF_PATTERN.test(proof);
}

/** Stores a client-derived proof: SHA-256(random salt || proof). Costs microseconds. */
export async function hashPasswordProof(proof: string) {
  if (!isValidPasswordProof(proof)) throw new Error("PASSWORD_PROOF_INVALID");
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const hash = await proofDigest(proof, salt);
  return `${PROOF_HASH_ALGORITHM}$${PROOF_HASH_VERSION}$${bytesToBase64Url(salt)}$${bytesToBase64Url(hash)}`;
}

/**
 * Verifies a login. `upgrade` is true when the stored hash is in the legacy
 * format and should be replaced with `hashPasswordProof(credential.proof)`.
 */
export async function verifyCredential(
  credential: { password: string; proof: string },
  encodedHash: string | null | undefined,
): Promise<{ valid: boolean; upgrade: boolean; resetRequired?: boolean }> {
  const parsed = parseHash(encodedHash);
  if (parsed?.kind === "legacy") {
    if (isCloudflareWorkersRuntime() && parsed.iterations > WORKERS_PBKDF2_MAX) {
      // Created on the old Node/VPS runtime (600k); Workers cannot derive it.
      // Fail closed and ask the user to set a new password by e-mail.
      await proofDigest(credential.proof, DUMMY_SALT);
      return { valid: false, upgrade: false, resetRequired: true };
    }
    const actual = await legacyDerive(credential.password, parsed.salt, parsed.iterations);
    const valid = constantTimeEqual(actual, parsed.hash) && isValidPasswordProof(credential.proof);
    return { valid, upgrade: valid };
  }
  // Proof hashes and unknown accounts take the same cheap path (no timing oracle).
  const salt = parsed?.salt ?? DUMMY_SALT;
  const expected = parsed?.hash ?? DUMMY_HASH;
  const actual = await proofDigest(credential.proof, salt);
  const valid = parsed !== null && isValidPasswordProof(credential.proof) && constantTimeEqual(actual, expected);
  return { valid, upgrade: false };
}

export const passwordHashPolicy = {
  algorithm: PROOF_HASH_ALGORITHM,
  version: PROOF_HASH_VERSION,
  clientIterations: PASSWORD_PROOF_ITERATIONS,
};
