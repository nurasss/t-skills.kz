/**
 * Sign in with Google (OpenID Connect authorization code flow with PKCE).
 *
 * Only the scopes `openid email` are requested; T-Skills keeps the Google
 * account id (`sub`), the e-mail and nothing else. Google tokens are never
 * stored. CPU cost per request is a SHA-256 and one RS256 signature check,
 * well within the Workers Free budget; the token exchange and the JWKS fetch
 * are I/O.
 */
import { getRuntimeEnv } from "@/db";
import { isLocalAuthEnvironment } from "@/lib/auth-utils";

export const GOOGLE_SCOPES = "openid email";
export const GOOGLE_FLOW_COOKIE = "orbita_google";
export const GOOGLE_FLOW_TTL_SECONDS = 10 * 60;

type Endpoints = { authorize: string; token: string; jwks: string; issuers: string[] };

const GOOGLE_ENDPOINTS: Endpoints = {
  authorize: "https://accounts.google.com/o/oauth2/v2/auth",
  token: "https://oauth2.googleapis.com/token",
  jwks: "https://www.googleapis.com/oauth2/v3/certs",
  issuers: ["https://accounts.google.com", "accounts.google.com"],
};

export class GoogleAuthError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "GoogleAuthError";
  }
}

export function googleConfig() {
  const env = getRuntimeEnv();
  const clientId = env.GOOGLE_CLIENT_ID?.trim() ?? "";
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim() ?? "";
  const testBase = env.GOOGLE_OAUTH_TEST_BASE?.trim().replace(/\/+$/, "");
  // A fake provider is honoured only in local development, never in production.
  const endpoints: Endpoints = testBase && isLocalAuthEnvironment(env)
    ? { authorize: `${testBase}/authorize`, token: `${testBase}/token`, jwks: `${testBase}/jwks`, issuers: [testBase] }
    : GOOGLE_ENDPOINTS;
  const enabled = env.GOOGLE_LOGIN_ENABLED?.trim().toLowerCase() === "true" && Boolean(clientId) && Boolean(clientSecret);
  return { enabled, clientId, clientSecret, endpoints };
}

export function isGoogleLoginEnabled() {
  try {
    return googleConfig().enabled;
  } catch {
    return false;
  }
}

function base64UrlEncode(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function base64UrlDecode(value: string) {
  const padded = value.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - (value.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function randomValue() {
  return base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)));
}

export type GoogleFlowState = {
  state: string;
  verifier: string;
  nonce: string;
  returnTo: string;
  consent: boolean;
};

/** Cookie payload: HttpOnly, 10 minutes; only this browser can finish the flow. */
export function encodeFlowState(flow: GoogleFlowState) {
  return base64UrlEncode(new TextEncoder().encode(JSON.stringify(flow)));
}

export function decodeFlowState(value: string | null): GoogleFlowState | null {
  if (!value || value.length > 2048) return null;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(base64UrlDecode(value))) as Partial<GoogleFlowState>;
    if (typeof parsed.state !== "string" || typeof parsed.verifier !== "string" || typeof parsed.nonce !== "string") return null;
    return {
      state: parsed.state,
      verifier: parsed.verifier,
      nonce: parsed.nonce,
      returnTo: typeof parsed.returnTo === "string" ? parsed.returnTo : "/account",
      consent: parsed.consent === true,
    };
  } catch {
    return null;
  }
}

export async function beginGoogleFlow(input: { redirectUri: string; returnTo: string; consent: boolean }) {
  const config = googleConfig();
  if (!config.enabled) throw new GoogleAuthError("GOOGLE_DISABLED");
  const flow: GoogleFlowState = { state: randomValue(), verifier: randomValue(), nonce: randomValue(), returnTo: input.returnTo, consent: input.consent };
  const challenge = base64UrlEncode(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(flow.verifier))));
  const url = new URL(config.endpoints.authorize);
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", GOOGLE_SCOPES);
  url.searchParams.set("state", flow.state);
  url.searchParams.set("nonce", flow.nonce);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("prompt", "select_account");
  return { authorizeUrl: url.toString(), flow };
}

type Jwk = JsonWebKey & { kid?: string };
let jwksCache: { url: string; keys: Jwk[]; expiresAt: number } | null = null;

async function fetchJwks(url: string, force = false): Promise<Jwk[]> {
  if (!force && jwksCache && jwksCache.url === url && jwksCache.expiresAt > Date.now()) return jwksCache.keys;
  const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new GoogleAuthError("GOOGLE_JWKS_UNAVAILABLE");
  const body = (await response.json()) as { keys?: Jwk[] };
  const keys = Array.isArray(body.keys) ? body.keys : [];
  jwksCache = { url, keys, expiresAt: Date.now() + 60 * 60 * 1000 };
  return keys;
}

export type GoogleIdentity = { subject: string; email: string };

/** Verifies an ID token: RS256 signature, issuer, audience, expiry, nonce, verified e-mail. */
export async function verifyGoogleIdToken(idToken: string, expectedNonce: string, now = Date.now()): Promise<GoogleIdentity> {
  const config = googleConfig();
  const parts = idToken.split(".");
  if (parts.length !== 3) throw new GoogleAuthError("GOOGLE_TOKEN_INVALID");
  let header: { alg?: string; kid?: string };
  let claims: Record<string, unknown>;
  try {
    header = JSON.parse(new TextDecoder().decode(base64UrlDecode(parts[0])));
    claims = JSON.parse(new TextDecoder().decode(base64UrlDecode(parts[1])));
  } catch {
    throw new GoogleAuthError("GOOGLE_TOKEN_INVALID");
  }
  if (header.alg !== "RS256" || !header.kid) throw new GoogleAuthError("GOOGLE_TOKEN_INVALID");

  let jwk = (await fetchJwks(config.endpoints.jwks)).find((key) => key.kid === header.kid);
  if (!jwk) jwk = (await fetchJwks(config.endpoints.jwks, true)).find((key) => key.kid === header.kid);
  if (!jwk) throw new GoogleAuthError("GOOGLE_TOKEN_INVALID");
  const key = await crypto.subtle.importKey("jwk", { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: "RS256", ext: true }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const signed = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, base64UrlDecode(parts[2]) as BufferSource, signed as BufferSource);
  if (!valid) throw new GoogleAuthError("GOOGLE_TOKEN_INVALID");

  const audience = claims.aud;
  const audienceOk = audience === config.clientId || (Array.isArray(audience) && audience.includes(config.clientId) && claims.azp === config.clientId);
  const expiresAt = Number(claims.exp) * 1000;
  const issuedAt = Number(claims.iat) * 1000;
  if (
    typeof claims.iss !== "string" || !config.endpoints.issuers.includes(claims.iss) ||
    !audienceOk ||
    !Number.isFinite(expiresAt) || expiresAt < now - 60_000 ||
    !Number.isFinite(issuedAt) || issuedAt > now + 5 * 60_000 ||
    claims.nonce !== expectedNonce ||
    typeof claims.sub !== "string" || claims.sub.length === 0 || claims.sub.length > 255
  ) {
    throw new GoogleAuthError("GOOGLE_TOKEN_INVALID");
  }
  const email = typeof claims.email === "string" ? claims.email.trim().toLowerCase() : "";
  if (!email || email.length > 254 || !email.includes("@")) throw new GoogleAuthError("GOOGLE_EMAIL_MISSING");
  if (claims.email_verified !== true && claims.email_verified !== "true") throw new GoogleAuthError("GOOGLE_EMAIL_UNVERIFIED");
  return { subject: claims.sub, email };
}

/** Exchanges the authorization code (with the PKCE verifier) and verifies the returned ID token. */
export async function completeGoogleFlow(input: { code: string; redirectUri: string; flow: GoogleFlowState }): Promise<GoogleIdentity> {
  const config = googleConfig();
  if (!config.enabled) throw new GoogleAuthError("GOOGLE_DISABLED");
  const body = new URLSearchParams({
    code: input.code,
    client_id: config.clientId,
    client_secret: config.clientSecret,
    redirect_uri: input.redirectUri,
    grant_type: "authorization_code",
    code_verifier: input.flow.verifier,
  });
  let response: Response;
  try {
    response = await fetch(config.endpoints.token, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: body.toString(),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new GoogleAuthError("GOOGLE_EXCHANGE_FAILED");
  }
  if (!response.ok) throw new GoogleAuthError("GOOGLE_EXCHANGE_FAILED");
  const payload = (await response.json().catch(() => null)) as { id_token?: unknown } | null;
  if (!payload || typeof payload.id_token !== "string") throw new GoogleAuthError("GOOGLE_EXCHANGE_FAILED");
  return verifyGoogleIdToken(payload.id_token, input.flow.nonce);
}
