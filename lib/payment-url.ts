/** Stripe returns a hosted Checkout URL; never redirect to an arbitrary provider response. */
export function isHostedStripeCheckoutUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "checkout.stripe.com" && url.pathname.startsWith("/c/pay/") && url.pathname.length > "/c/pay/".length;
  } catch {
    return false;
  }
}

const ALLOWED_BCC_HOSTS = new Set([
  "3dsecure.bcc.kz",
  "test3ds.bcc.kz",
  "pay.bcc.kz",
  "merchant.bcc.kz",
  "api.bcc.kz",
]);

/** Validates that a BCC gateway URL points to an official Bank CenterCredit HTTPS host. */
export function isAllowedBccGatewayUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && ALLOWED_BCC_HOSTS.has(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}

