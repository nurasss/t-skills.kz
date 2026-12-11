import { NextResponse } from "next/server";

import { safeReturnTo, setFlowCookie, trustedAppBaseUrl } from "@/lib/app-auth";
import { beginGoogleFlow, encodeFlowState, GOOGLE_FLOW_COOKIE, GOOGLE_FLOW_TTL_SECONDS, isGoogleLoginEnabled } from "@/lib/google-oauth";

/**
 * Starts "Sign in with Google": stores state, PKCE verifier and nonce in a
 * short-lived HttpOnly cookie and redirects to Google. `consent=1` is sent by
 * the sign-up form only after the terms and privacy boxes were ticked; it is
 * required to create a new account.
 */
export async function GET(request: Request) {
  if (!isGoogleLoginEnabled()) return NextResponse.json({ error: "NOT_FOUND" }, { status: 404, headers: { "Cache-Control": "no-store" } });
  const url = new URL(request.url);
  const base = trustedAppBaseUrl(request);
  const { authorizeUrl, flow } = await beginGoogleFlow({
    redirectUri: `${base}/api/auth/google/callback`,
    returnTo: safeReturnTo(url.searchParams.get("return_to")),
    consent: url.searchParams.get("consent") === "1",
  });
  const response = NextResponse.redirect(authorizeUrl, 302);
  response.headers.set("Cache-Control", "no-store");
  setFlowCookie(response, GOOGLE_FLOW_COOKIE, encodeFlowState(flow), GOOGLE_FLOW_TTL_SECONDS);
  return response;
}
