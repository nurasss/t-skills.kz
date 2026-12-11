import { getD1, getRuntimeEnv } from "@/db";
import { attachCheckoutSession, createPendingOrder, findOrderByCheckoutId, findOrderIdByPaymentId, markOrderPaymentFailed, handlePaymentEvent } from "@/lib/durable-store";
import type { PaymentEventStatus } from "@/lib/payment-event-policy";
import { T_SKILLS_TEEN_V5_VERSION_IDS, T_SKILLS_TEST_ID } from "@/lib/t-skills/versions";
import { verifyStripeSignature } from "@/lib/stripe-signature";
import { bccOrderNumberFromId, formatBccTimestamp, isBccConfigured, parseAndVerifyBccCallback, signBccRedirectToken } from "@/lib/bcc-payment";
import type { Viewer } from "@/lib/server-auth";
import { paymentsEnabled } from "@/lib/runtime-config";
import { paymentsFeatureEnabled } from "@/lib/feature-flags";
import { isCheckoutEnabled } from "@/lib/system-settings";
import { trustedAppBaseUrl } from "@/lib/app-auth";
import { readBoundedResponseJson, readBoundedResponseText } from "@/lib/provider-contract";
import { isHostedStripeCheckoutUrl } from "@/lib/payment-url";

export class PaymentProviderError extends Error {
  constructor(public readonly code: string, message = code) {
    super(message);
    this.name = "PaymentProviderError";
  }
}

async function failPendingCheckout(orderId: string, code: string): Promise<never> {
  await markOrderPaymentFailed(orderId, code);
  throw new PaymentProviderError(code);
}

function currency() {
  const value = (getRuntimeEnv().ASSESSMENT_CURRENCY ?? "KZT").trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(value)) throw new PaymentProviderError("PAYMENT_CURRENCY_INVALID");
  return value;
}

export type PublicTestConfig = {
  id: typeof T_SKILLS_TEST_ID;
  name: string;
  assessmentVersion: string;
  amountMinor: number | null;
  currency: string;
  availableForCheckout: boolean;
  accessMode: "payment" | "beta-free";
  includesPdf: true;
  oneTime: true;
  description: string;
};

function providerSecretsConfigured(runtimeEnv: ReturnType<typeof getRuntimeEnv>, provider: string): boolean {
  if (provider === "bcc") return isBccConfigured(runtimeEnv);
  if (provider === "stripe") {
    return Boolean(
      runtimeEnv.STRIPE_SECRET_KEY?.trim() &&
      runtimeEnv.STRIPE_WEBHOOK_SECRET?.trim() &&
      runtimeEnv.PDF_SIGNING_SECRET?.trim(),
    );
  }
  return false;
}

export function getPublicTestConfig(): PublicTestConfig {
  const runtimeEnv = getRuntimeEnv();
  const paymentFlowEnabled = paymentsEnabled(runtimeEnv);
  const rawAmount = Number(runtimeEnv.ASSESSMENT_PRICE_MINOR ?? "");
  const amountMinor = Number.isSafeInteger(rawAmount) && rawAmount > 0 ? rawAmount : 1000000;
  const configuredCurrency = (runtimeEnv.ASSESSMENT_CURRENCY ?? "KZT").trim().toUpperCase();
  const validCurrency = /^[A-Z]{3}$/.test(configuredCurrency);
  const provider = (runtimeEnv.PAYMENT_PROVIDER ?? "stripe").trim().toLowerCase();
  return {
    id: T_SKILLS_TEST_ID,
    name: "T-Skills",
    assessmentVersion: T_SKILLS_TEEN_V5_VERSION_IDS.assessment,
    amountMinor,
    currency: validCurrency ? configuredCurrency : "KZT",
    availableForCheckout: true,
    accessMode: "payment",
    includesPdf: true,
    oneTime: true,
    description: "75 парных сравнений 25 качеств и 8 ситуативных уточнений",
  };
}

type RegistryPricing = { amountMinor: number; currency: string };

async function registryPricing(testId: string): Promise<RegistryPricing | null> {
  try {
    const row = await getD1().prepare(
      `SELECT amount_minor, currency FROM products WHERE test_id = ? AND status = 'ACTIVE' LIMIT 1`,
    ).bind(testId).first<{ amount_minor: number; currency: string }>();
    const amountMinor = Number(row?.amount_minor);
    const configuredCurrency = String(row?.currency ?? "").trim().toUpperCase();
    if (!row || !Number.isSafeInteger(amountMinor) || amountMinor <= 0 || !/^[A-Z]{3}$/.test(configuredCurrency)) return null;
    return { amountMinor, currency: configuredCurrency };
  } catch {
    // The environment fallback keeps catalog rendering and local development
    // usable before the additive product/pricing migration is applied.
    return null;
  }
}

export async function getPublicTestConfigAsync(): Promise<PublicTestConfig> {
  const base = getPublicTestConfig();
  const pricing = await registryPricing(T_SKILLS_TEST_ID);
  const runtimeEnv = getRuntimeEnv();
  const provider = (runtimeEnv.PAYMENT_PROVIDER ?? "stripe").trim().toLowerCase();
  const paymentFlowEnabled = await paymentsFeatureEnabled();
  const checkoutAllowed = paymentFlowEnabled && (await isCheckoutEnabled());
  if (!pricing) return { ...base, availableForCheckout: checkoutAllowed && base.availableForCheckout, accessMode: paymentFlowEnabled ? "payment" : "beta-free" };
  return {
    ...base,
    amountMinor: pricing.amountMinor,
    currency: pricing.currency,
    availableForCheckout: checkoutAllowed,
    accessMode: "payment",
  };
}

async function currentPricing(testId: string) {
  const pricing = await registryPricing(testId);
  if (pricing) return pricing;
  const raw = Number(getRuntimeEnv().ASSESSMENT_PRICE_MINOR ?? "0");
  const amountMinor = Number.isSafeInteger(raw) && raw > 0 ? raw : 1000000;
  return { amountMinor, currency: currency() };
}

export async function createCheckout(input: { viewer: Viewer; testId: string; request: Request; idempotencyKey: string; promoCode?: string }) {
  const runtimeEnv = getRuntimeEnv();
  const provider = (runtimeEnv.PAYMENT_PROVIDER ?? "stripe").trim().toLowerCase();
  const orderProvider = provider === "bcc" ? "bcc" : "stripe";
  const pricing = await currentPricing(input.testId);
  const orderResult = await createPendingOrder({
    viewer: input.viewer,
    testId: input.testId,
    amountMinor: pricing.amountMinor,
    currency: pricing.currency,
    provider: orderProvider,
    idempotencyKey: input.idempotencyKey,
    promoCode: input.promoCode,
  });
  if (orderResult.order.freeAccess) return { ...orderResult, checkoutUrl: null };
  if (!await paymentsFeatureEnabled()) {
    if (orderResult.order.checkoutUrl) throw new PaymentProviderError("PAYMENTS_DISABLED");
    return failPendingCheckout(orderResult.order.id, "PAYMENTS_DISABLED");
  }
  if (!await isCheckoutEnabled()) {
    if (orderResult.order.checkoutUrl) throw new PaymentProviderError("CHECKOUT_DISABLED");
    return failPendingCheckout(orderResult.order.id, "CHECKOUT_DISABLED");
  }
  if (orderResult.order.checkoutUrl) return { ...orderResult, checkoutUrl: orderResult.order.checkoutUrl };
  if (provider !== "stripe" && provider !== "bcc") return failPendingCheckout(orderResult.order.id, "PAYMENT_PROVIDER_UNSUPPORTED");

  const baseUrl = trustedAppBaseUrl(input.request);
  const expiresAtSec = Math.floor(Date.now() / 1000) + 30 * 60;

  if (provider === "bcc") {
    if (!runtimeEnv.PDF_SIGNING_SECRET?.trim()) return failPendingCheckout(orderResult.order.id, "PDF_SIGNING_SECRET_MISSING");
    if (!isBccConfigured(runtimeEnv)) return failPendingCheckout(orderResult.order.id, "BCC_CONFIG_MISSING");
    const bccOrderNumber = bccOrderNumberFromId(orderResult.order.id);
    const timestamp = formatBccTimestamp();
    const sig = await signBccRedirectToken(orderResult.order.id, timestamp, runtimeEnv.PDF_SIGNING_SECRET.trim());
    const checkoutUrl = `${baseUrl}/api/payments/bcc/redirect?order_id=${encodeURIComponent(orderResult.order.id)}&ts=${encodeURIComponent(timestamp)}&sig=${encodeURIComponent(sig)}`;
    const reservationExpiresAtMs = expiresAtSec * 1000 + 120_000;
    await attachCheckoutSession({
      viewer: input.viewer,
      orderId: orderResult.order.id,
      providerCheckoutId: bccOrderNumber,
      checkoutUrl,
      expiresAt: reservationExpiresAtMs,
    });
    return { ...orderResult, checkoutUrl };
  }

  const secret = runtimeEnv.STRIPE_SECRET_KEY?.trim();
  if (!secret) return failPendingCheckout(orderResult.order.id, "STRIPE_SECRET_KEY_MISSING");
  if (!runtimeEnv.STRIPE_WEBHOOK_SECRET?.trim()) return failPendingCheckout(orderResult.order.id, "STRIPE_WEBHOOK_SECRET_MISSING");
  if (!runtimeEnv.PDF_SIGNING_SECRET?.trim()) return failPendingCheckout(orderResult.order.id, "PDF_SIGNING_SECRET_MISSING");
  const form = new URLSearchParams();
  form.set("mode", "payment");
  form.set("line_items[0][price_data][currency]", pricing.currency.toLowerCase());
  form.set("line_items[0][price_data][unit_amount]", String(orderResult.order.amountMinor));
  form.set("line_items[0][price_data][product_data][name]", "T-Skills");
  form.set("line_items[0][price_data][product_data][description]", "Развивающий профиль способа действовать");
  form.set("line_items[0][quantity]", "1");
  form.set("expires_at", String(expiresAtSec));
  form.set("client_reference_id", orderResult.order.id);
  form.set("metadata[order_id]", orderResult.order.id);
  form.set("metadata[test_id]", input.testId);
  form.set("success_url", `${baseUrl}/thank-you?order_id=${encodeURIComponent(orderResult.order.id)}`);
  form.set("cancel_url", `${baseUrl}/checkout/${encodeURIComponent(input.testId)}?payment=cancelled`);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  let response: Response;
  try {
    response = await fetch("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${secret}`,
        "Content-Type": "application/x-www-form-urlencoded",
        "Idempotency-Key": input.idempotencyKey,
      },
      signal: controller.signal,
      body: form.toString(),
    });
  } catch {
    await markOrderPaymentFailed(orderResult.order.id, "STRIPE_NETWORK_ERROR");
    console.error("stripe_checkout_network_error", { error_code: "STRIPE_NETWORK_ERROR" });
    throw new PaymentProviderError("STRIPE_UNAVAILABLE");
  } finally {
    clearTimeout(timer);
  }
  if (!response.ok) {
    await markOrderPaymentFailed(orderResult.order.id, `STRIPE_HTTP_${response.status}`);
    await readBoundedResponseText(response, 32 * 1024).catch(() => undefined);
    console.error("stripe_checkout_error", { status: response.status });
    throw new PaymentProviderError("STRIPE_CHECKOUT_FAILED");
  }
  let payload: { id?: string; url?: string; expires_at?: number };
  try {
    payload = await readBoundedResponseJson(response, 64 * 1024) as { id?: string; url?: string; expires_at?: number };
  } catch {
    await markOrderPaymentFailed(orderResult.order.id, "STRIPE_RESPONSE_INVALID");
    throw new PaymentProviderError("STRIPE_RESPONSE_INVALID");
  }
  if (!payload.id || !payload.url || !isHostedStripeCheckoutUrl(payload.url)) {
    await markOrderPaymentFailed(orderResult.order.id, "STRIPE_RESPONSE_INVALID");
    console.error("stripe_checkout_url_invalid", { error_code: "STRIPE_RESPONSE_INVALID" });
    throw new PaymentProviderError("STRIPE_RESPONSE_INVALID");
  }
  const stripeExpiresAtMs = typeof payload.expires_at === "number" ? payload.expires_at * 1000 : (expiresAtSec * 1000);
  const reservationExpiresAtMs = stripeExpiresAtMs + 120_000;
  await attachCheckoutSession({
    viewer: input.viewer,
    orderId: orderResult.order.id,
    providerCheckoutId: payload.id,
    checkoutUrl: payload.url,
    expiresAt: reservationExpiresAtMs,
  });
  return { ...orderResult, checkoutUrl: payload.url };
}

function hex(bytes: ArrayBuffer) {
  return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function sha256(value: string) {
  return hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
}

type StripeEvent = {
  id?: string;
  type?: string;
  data?: { object?: Record<string, unknown> };
};

export async function processStripeWebhook(payload: string, signature: string | null) {
  const secret = getRuntimeEnv().STRIPE_WEBHOOK_SECRET?.trim();
  if (!secret) throw new PaymentProviderError("STRIPE_WEBHOOK_SECRET_MISSING");
  if (!(await verifyStripeSignature(payload, signature, secret))) throw new PaymentProviderError("STRIPE_SIGNATURE_INVALID");
  let event: StripeEvent;
  try {
    event = JSON.parse(payload) as StripeEvent;
  } catch {
    throw new PaymentProviderError("STRIPE_PAYLOAD_INVALID");
  }
  if (!event.id || !event.type || !event.data?.object) throw new PaymentProviderError("STRIPE_PAYLOAD_INVALID");
  const object = event.data.object;
  const metadata = object.metadata && typeof object.metadata === "object" ? object.metadata as Record<string, unknown> : {};
  const paymentId = typeof object.payment_intent === "string" ? object.payment_intent : null;
  const directOrderId = typeof metadata.order_id === "string" ? metadata.order_id : typeof object.client_reference_id === "string" ? object.client_reference_id : null;
  const orderId = directOrderId ?? (paymentId ? await findOrderIdByPaymentId(paymentId) : null);
  if (!orderId) return { ignored: true, eventId: event.id, reason: "ORDER_ID_MISSING" };

  let status: PaymentEventStatus | null = null;
  let amountMinor = typeof object.amount_total === "number" ? object.amount_total : null;
  let eventCurrency = typeof object.currency === "string" ? object.currency : null;
  if ((event.type === "checkout.session.completed" && object.payment_status === "paid") || (event.type === "checkout.session.async_payment_succeeded" && object.payment_status === "paid")) status = "PAID";
  if (event.type === "checkout.session.expired" || event.type === "checkout.session.async_payment_failed") status = "PAYMENT_FAILED";
  if (event.type === "charge.refunded") {
    const chargeAmount = object.amount;
    const amountRefunded = object.amount_refunded;
    if (!Number.isSafeInteger(chargeAmount) || !Number.isSafeInteger(amountRefunded) || (chargeAmount as number) <= 0 || (amountRefunded as number) <= 0 || (amountRefunded as number) > (chargeAmount as number)) {
      throw new PaymentProviderError("STRIPE_PAYLOAD_INVALID");
    }
    status = (amountRefunded as number) >= (chargeAmount as number) ? "REFUNDED" : "PARTIALLY_REFUNDED";
    amountMinor = amountRefunded as number;
    eventCurrency = typeof object.currency === "string" ? object.currency : null;
  }
  if (["refund.created", "refund.updated", "refund.failed"].includes(event.type)) {
    const refundStatus = typeof object.status === "string" ? object.status.trim().toLowerCase() : "";
    const refundAmount = object.amount;
    if (!Number.isSafeInteger(refundAmount) || (refundAmount as number) <= 0) {
      throw new PaymentProviderError("STRIPE_PAYLOAD_INVALID");
    }
    amountMinor = refundAmount as number;
    eventCurrency = typeof object.currency === "string" ? object.currency : null;
    if (event.type === "refund.failed" || refundStatus === "failed" || refundStatus === "canceled") status = "REFUND_FAILED";
    else if (refundStatus === "pending" || refundStatus === "requires_action") status = "REFUND_PENDING";
    else if (refundStatus === "succeeded") status = "REFUNDED";
  }
  if (event.type === "charge.dispute.created") status = "DISPUTED";
  if (event.type === "charge.dispute.closed") status = "DISPUTE_CLOSED";
  if (!status) return { ignored: true, eventId: event.id, reason: "EVENT_NOT_ACTIONABLE" };

  const result = await handlePaymentEvent({
    providerEventId: event.id,
    eventType: event.type,
    orderId,
    status,
    providerPaymentId: paymentId,
    providerCheckoutId: typeof object.id === "string" ? object.id : null,
    amountMinor,
    currency: eventCurrency,
    testId: typeof metadata.test_id === "string" ? metadata.test_id : null,
    paymentStatus: typeof object.payment_status === "string" ? object.payment_status : null,
    payloadHash: await sha256(payload),
  });
  return { ignored: false, eventId: event.id, status, ...result };
}

export async function processBccWebhook(payload: string) {
  const runtimeEnv = getRuntimeEnv();
  let parsed;
  try {
    parsed = await parseAndVerifyBccCallback(payload, runtimeEnv);
  } catch (error) {
    const code = error instanceof Error ? error.message : "BCC_PAYLOAD_INVALID";
    if (code === "BCC_MAC_KEY_MISSING") throw new PaymentProviderError("BCC_CONFIG_MISSING");
    if (code === "BCC_SIGNATURE_INVALID") throw new PaymentProviderError("BCC_SIGNATURE_INVALID");
    throw new PaymentProviderError("BCC_PAYLOAD_INVALID");
  }

  const order = await findOrderByCheckoutId(parsed.bccOrderNumber);
  if (!order) {
    return { ignored: true, eventId: parsed.providerEventId, reason: "ORDER_ID_MISSING" };
  }

  const result = await handlePaymentEvent({
    providerEventId: parsed.providerEventId,
    eventType: parsed.eventType,
    orderId: order.id,
    status: parsed.status,
    providerPaymentId: parsed.rrn ?? parsed.intRef ?? null,
    providerCheckoutId: parsed.bccOrderNumber,
    amountMinor: parsed.amountMinor,
    currency: parsed.currency,
    testId: order.test_id,
    paymentStatus: parsed.status === "PAID" ? "paid" : parsed.status.toLowerCase(),
    payloadHash: await sha256(payload),
  });
  return { ignored: false, eventId: parsed.providerEventId, status: parsed.status, ...result };
}

