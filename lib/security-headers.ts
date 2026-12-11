export const REQUEST_ID_HEADER = "X-Request-ID";

const REQUEST_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/;

export function requestIdFrom(request: Request) {
  const supplied = request.headers.get(REQUEST_ID_HEADER)?.trim();
  if (supplied && REQUEST_ID_PATTERN.test(supplied)) return supplied;
  return crypto.randomUUID();
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Plain-HTTP requests to a public host are answered with a permanent redirect
 * to HTTPS (308 keeps the method and body). HSTS alone only protects browsers
 * that already visited over HTTPS. Local development (loopback, *.localhost)
 * keeps working over HTTP.
 */
export function httpsRedirectFor(request: Request): Response | null {
  const url = new URL(request.url);
  if (url.protocol !== "http:") return null;
  const host = url.hostname.toLowerCase();
  if (LOOPBACK_HOSTS.has(host) || host.endsWith(".localhost")) return null;
  url.protocol = "https:";
  url.port = "";
  return new Response(null, {
    status: 308,
    headers: { Location: url.toString(), "Cache-Control": "public, max-age=3600", "Strict-Transport-Security": "max-age=31536000; includeSubDomains; preload" },
  });
}

export function createCspNonce() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes));
}

export function contentSecurityPolicy(nonce?: string) {
  return [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    // BCC gateways listen on non-default ports (e.g. test3ds.bcc.kz:5445), and a
    // CSP host source without a port matches only :443.
    "form-action 'self' https://checkout.stripe.com https://3dsecure.bcc.kz https://3dsecure.bcc.kz:* https://test3ds.bcc.kz https://test3ds.bcc.kz:* https://pay.bcc.kz",
    `script-src 'self'${nonce ? ` 'nonce-${nonce}'` : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self' data:",
    "connect-src 'self' https://api.stripe.com https://3dsecure.bcc.kz https://test3ds.bcc.kz",
    "frame-src 'self' https://checkout.stripe.com https://3dsecure.bcc.kz https://test3ds.bcc.kz",
    "worker-src 'self' blob:",
  ].join("; ");
}

export const SECURITY_HEADERS: Record<string, string> = {
  "Content-Security-Policy": contentSecurityPolicy(),
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains; preload",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(self)",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "X-DNS-Prefetch-Control": "off",
};

export function applySecurityHeaders(response: Response, requestId: string, nonce?: string) {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    if (!headers.has(name)) headers.set(name, value);
  }
  if (nonce) headers.set("Content-Security-Policy", contentSecurityPolicy(nonce));
  headers.set(REQUEST_ID_HEADER, requestId);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export function normalizeRoute(pathname: string) {
  return pathname
    .replace(/\b(?:sess|ord|rep|privacy|aud|tel|adaptive|ent)_[A-Za-z0-9_-]+\b/g, ":id")
    .replace(/\/(?:[A-Za-z0-9_-]{24,})\b/g, "/:id");
}
