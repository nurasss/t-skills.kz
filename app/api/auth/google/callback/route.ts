import { NextResponse } from "next/server";

import { clearFlowCookie, constantTimeTokenEqual, cookieValue, createSession, safeReturnTo, setSessionCookie, trustedAppBaseUrl } from "@/lib/app-auth";
import { checkAuthRateLimit } from "@/lib/auth-rate-limit";
import { resolveGoogleAccount } from "@/lib/google-account";
import { completeGoogleFlow, decodeFlowState, GOOGLE_FLOW_COOKIE, GoogleAuthError, isGoogleLoginEnabled } from "@/lib/google-oauth";

function redirectTo(location: string) {
  const response = NextResponse.redirect(location, 302);
  response.headers.set("Cache-Control", "no-store");
  clearFlowCookie(response, GOOGLE_FLOW_COOKIE);
  return response;
}

export async function GET(request: Request) {
  const base = trustedAppBaseUrl(request);
  const fail = (code: string) => redirectTo(`${base}/auth?mode=${code === "CONSENT_REQUIRED" ? "register" : "login"}&google_error=${encodeURIComponent(code)}`);
  if (!isGoogleLoginEnabled()) return fail("GOOGLE_DISABLED");

  const url = new URL(request.url);
  // The flow cookie exists only in the browser that pressed the button, so a
  // callback link forged by someone else (login CSRF) never matches.
  const flow = decodeFlowState(cookieValue(request, GOOGLE_FLOW_COOKIE));
  const state = url.searchParams.get("state");
  if (!flow || !state || !constantTimeTokenEqual(flow.state, state)) return fail("GOOGLE_STATE_INVALID");
  if (url.searchParams.get("error")) return fail("GOOGLE_DENIED");
  const code = url.searchParams.get("code");
  if (!code || code.length > 2048) return fail("GOOGLE_DENIED");

  const rate = await checkAuthRateLimit(request, "google", 20, 15 * 60 * 1000);
  if (!rate.allowed) return fail("RATE_LIMITED");

  try {
    const identity = await completeGoogleFlow({ code, redirectUri: `${base}/api/auth/google/callback`, flow });
    const { userId } = await resolveGoogleAccount(identity, flow.consent);
    const session = await createSession(userId);
    const response = redirectTo(`${base}${safeReturnTo(flow.returnTo)}`);
    setSessionCookie(response, session);
    return response;
  } catch (error) {
    if (error instanceof GoogleAuthError) return fail(error.code);
    console.error("google_login_failed", { error_code: "GOOGLE_LOGIN_FAILED" });
    return fail("GOOGLE_LOGIN_FAILED");
  }
}
