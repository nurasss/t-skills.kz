import type { OrbitaRuntimeEnv } from "@/db";
import type { PaymentEventStatus } from "@/lib/payment-event-policy";
import { isAllowedBccGatewayUrl } from "@/lib/payment-url";

export const DEFAULT_BCC_GATEWAY_URL = "https://3dsecure.bcc.kz/webview";

export type BccMacAlgo = "SHA-1" | "SHA-256";

export function bccGatewayUrl(env: OrbitaRuntimeEnv): string {
  const configured = env.BCC_GATEWAY_URL?.trim();
  return configured && configured.length > 0 ? configured : DEFAULT_BCC_GATEWAY_URL;
}

export function bccMacAlgo(env: OrbitaRuntimeEnv): BccMacAlgo {
  const raw = (env.BCC_MAC_ALGO ?? "SHA-1").trim().toUpperCase();
  return raw === "SHA-256" || raw === "SHA256" ? "SHA-256" : "SHA-1";
}

/** ISO 4217 numeric codes for the currencies the BCC terminal may be set up for. */
const BCC_NUMERIC_CURRENCY: Record<string, string> = { KZT: "398", USD: "840", EUR: "978", RUB: "643" };
const BCC_ALPHA_CURRENCY: Record<string, string> = Object.fromEntries(
  Object.entries(BCC_NUMERIC_CURRENCY).map(([alpha, numeric]) => [numeric, alpha]),
);

/**
 * CURRENCY value sent to the gateway. BCC's e-commerce gateway expects the
 * ISO 4217 numeric code (KZT -> 398), as in the bank's test cases;
 * BCC_CURRENCY_FORMAT=alpha keeps the alphabetic code if the bank says so.
 */
export function bccCurrencyField(env: OrbitaRuntimeEnv, currency: string): string {
  const alpha = currency.trim().toUpperCase();
  if ((env.BCC_CURRENCY_FORMAT ?? "numeric").trim().toLowerCase() === "alpha") return alpha;
  return BCC_NUMERIC_CURRENCY[alpha] ?? alpha;
}

/** Maps a gateway CURRENCY value (numeric or alphabetic) to the alphabetic code orders use. */
export function normalizeBccCurrency(value: string): string {
  const trimmed = value.trim().toUpperCase();
  return BCC_ALPHA_CURRENCY[trimmed] ?? trimmed;
}

export function isBccConfigured(env: OrbitaRuntimeEnv): boolean {
  const merchant = env.BCC_MERCHANT_ID?.trim() ?? "";
  const terminal = env.BCC_TERMINAL_ID?.trim() ?? "";
  const macKey = env.BCC_MAC_KEY?.trim() ?? "";
  const pdfSecret = env.PDF_SIGNING_SECRET?.trim() ?? "";
  const gateway = bccGatewayUrl(env);
  return (
    merchant.length > 0 &&
    terminal.length > 0 &&
    /^[0-9a-fA-F]{32,128}$/.test(macKey) &&
    pdfSecret.length > 0 &&
    isAllowedBccGatewayUrl(gateway)
  );
}

/**
 * Formats a single field for BCC OpenWay / MPI MAC (P_SIGN) calculation:
 * non-empty value -> `<byte-or-char-length><value>`, empty -> `-`.
 */
export function formatBccMacField(value: string | null | undefined): string {
  const normalized = value === null || value === undefined ? "" : String(value);
  if (normalized.length === 0) return "-";
  return `${normalized.length}${normalized}`;
}

export function buildBccMacSource(fields: readonly (string | null | undefined)[]): string {
  return fields.map((field) => formatBccMacField(field)).join("");
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(clean)) {
    throw new Error("BCC_MAC_KEY_INVALID");
  }
  const bytes = new Uint8Array(clean.length / 2);
  for (let i = 0; i < clean.length; i += 2) {
    bytes[i / 2] = Number.parseInt(clean.slice(i, i + 2), 16);
  }
  return bytes;
}

function bytesToUpperHex(buffer: ArrayBuffer): string {
  return [...new Uint8Array(buffer)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
}

function constantTimeEqualHex(a: string, b: string): boolean {
  const left = a.trim().toUpperCase();
  const right = b.trim().toUpperCase();
  if (left.length === 0 || left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) {
    diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Computes BCC P_SIGN (HMAC-SHA1 or HMAC-SHA256) over the length-prefixed field list.
 */
export async function computeBccPSign(
  fields: readonly (string | null | undefined)[],
  hexKey: string,
  algo: BccMacAlgo = "SHA-1",
): Promise<string> {
  const keyBytes = hexToBytes(hexKey);
  const key = await crypto.subtle.importKey(
    "raw",
    keyBytes.buffer as ArrayBuffer,
    { name: "HMAC", hash: algo },
    false,
    ["sign"],
  );
  const message = new TextEncoder().encode(buildBccMacSource(fields));
  const signature = await crypto.subtle.sign("HMAC", key, message);
  return bytesToUpperHex(signature);
}

/**
 * Converts an internal order ID (`ord_<hex>`) into a deterministic 12-digit
 * numeric BCC ORDER identifier (BCC requires 6–20 digits, no leading zero).
 */
export function bccOrderNumberFromId(orderId: string): string {
  const hexDigits = orderId.replace(/[^0-9a-fA-F]/g, "").slice(0, 12).padEnd(12, "0");
  const numeric = (BigInt(`0x${hexDigits}`) % BigInt(900_000_000_000)) + BigInt(100_000_000_000);
  return numeric.toString(10);
}

/** Formats UTC date as YYYYMMDDHHMMSS required by BCC MPI TIMESTAMP. */
export function formatBccTimestamp(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    String(date.getUTCFullYear()) +
    pad(date.getUTCMonth() + 1) +
    pad(date.getUTCDate()) +
    pad(date.getUTCHours()) +
    pad(date.getUTCMinutes()) +
    pad(date.getUTCSeconds())
  );
}

/** Deterministic 16-char uppercase hex NONCE from orderId and timestamp. */
export async function deriveBccNonce(orderId: string, timestamp: string, secret: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`bcc-nonce:${orderId}:${timestamp}:${secret}`),
  );
  return bytesToUpperHex(digest).slice(0, 16);
}

export type BccCheckoutFormSpec = {
  actionUrl: string;
  fields: Record<string, string>;
};

/**
 * Builds the server-to-server NOTIFY_URL for BCC. The gateway expects the port
 * to be explicit, so default HTTPS URLs get `:443`; an explicitly configured
 * port is kept as-is and plain HTTP (local testing) is left untouched.
 */
export function bccNotifyUrl(baseUrl: string): string {
  const url = new URL(baseUrl);
  // WHATWG URL drops default ports (":443" for https), so restore it explicitly.
  const port = url.port ? `:${url.port}` : url.protocol === "https:" ? ":443" : "";
  const basePath = url.pathname.replace(/\/+$/, "");
  return `${url.protocol}//${url.hostname}${port}${basePath}/api/payments/webhook`;
}

/** Returns a syntactically valid IPv4/IPv6 address or null (never echoes arbitrary header text). */
export function normalizeBccClientIp(value: string | null | undefined): string | null {
  const ip = (value ?? "").split(",")[0]?.trim() ?? "";
  if (ip.length === 0 || ip.length > 45) return null;
  const ipv4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
  if (ipv4.test(ip)) return ip;
  if (/^[0-9a-fA-F:.]+$/.test(ip) && ip.includes(":")) return ip;
  return null;
}

/**
 * Browser-side snippet for the BCC redirect page: fills the M_INFO field with
 * base64(UTF-8 JSON) of the buyer's browser data (EMV 3-DS names, string
 * values, as in the bank's test cases) right before the form is submitted.
 * Kept as plain ES5 so it runs inline without bundling.
 */
export const BCC_M_INFO_SCRIPT = `function bccFillMInfo(form) {
  try {
    var s = window.screen || {};
    var info = {
      browserScreenHeight: String(s.height || ""),
      browserScreenWidth: String(s.width || ""),
      browserColorDepth: String(s.colorDepth || ""),
      browserLanguage: String(navigator.language || ""),
      browserTZ: String(new Date().getTimezoneOffset()),
      browserJavaEnabled: "false",
      browserJavascriptEnabled: "true"
    };
    var json = JSON.stringify(info);
    var bytes = new TextEncoder().encode(json);
    var bin = "";
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    var input = form.querySelector('input[name="M_INFO"]');
    if (!input) {
      input = document.createElement("input");
      input.type = "hidden";
      input.name = "M_INFO";
      form.appendChild(input);
    }
    input.value = btoa(bin);
  } catch (e) {
    console.error(e);
  }
}`;

export async function buildBccCheckoutForm(input: {
  env: OrbitaRuntimeEnv;
  orderId: string;
  bccOrderNumber: string;
  amountMinor: number;
  currency: string;
  customerEmail?: string | null;
  baseUrl: string;
  timestamp: string;
  /** Buyer's IP address (CLIENT_IP); the bank asks for the real one. */
  clientIp?: string | null;
}): Promise<BccCheckoutFormSpec> {
  const merchant = input.env.BCC_MERCHANT_ID?.trim() ?? "";
  const terminal = input.env.BCC_TERMINAL_ID?.trim() ?? "";
  const macKey = input.env.BCC_MAC_KEY?.trim() ?? "";
  const merchName = input.env.BCC_MERCH_NAME?.trim() || "T-SKILLS.KZ";
  // The bank requires MERCH_RN_ID to be unique per purchase (16 alphanumerics),
  // so it is always derived from the order and timestamp, never configured.
  const merchRnId =
    `TSK${bytesToUpperHex(
      (await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(`rn:${input.orderId}:${input.timestamp}`),
      )) as ArrayBuffer,
    ).slice(0, 13)}`;
  const merchGmt = input.env.BCC_MERCH_GMT?.trim() || "0";
  const amount = (input.amountMinor / 100).toFixed(2);
  const currency = bccCurrencyField(input.env, input.currency);
  const trtype = "1";
  const nonce = await deriveBccNonce(input.orderId, input.timestamp, macKey);
  const backref = `${input.baseUrl}/thank-you?order_id=${encodeURIComponent(input.orderId)}`;
  const notifyUrl = bccNotifyUrl(input.baseUrl);

  // Standard BCC MPI TRTYPE=1 MAC field order:
  // AMOUNT, CURRENCY, ORDER, MERCHANT, TERMINAL, MERCH_GMT, TIMESTAMP, TRTYPE, NONCE
  const pSign = await computeBccPSign(
    [amount, currency, input.bccOrderNumber, merchant, terminal, merchGmt, input.timestamp, trtype, nonce],
    macKey,
    bccMacAlgo(input.env),
  );

  const fields: Record<string, string> = {
    AMOUNT: amount,
    CURRENCY: currency,
    ORDER: input.bccOrderNumber,
    DESC: `T-Skills (${input.orderId})`,
    MERCH_NAME: merchName,
    MERCH_URL: input.baseUrl,
    MERCHANT: merchant,
    TERMINAL: terminal,
    EMAIL: input.customerEmail?.trim() || "",
    TRTYPE: trtype,
    LANG: "ru",
    COUNTRY: "KZ",
    MERCH_GMT: merchGmt,
    TIMESTAMP: input.timestamp,
    NONCE: nonce,
    BACKREF: backref,
    NOTIFY_URL: notifyUrl,
    P_SIGN: pSign,
  };
  fields.MERCH_RN_ID = merchRnId;
  const clientIp = normalizeBccClientIp(input.clientIp);
  if (clientIp) {
    fields.CLIENT_IP = clientIp;
  }
  // M_INFO (base64 JSON with the buyer's browser data) can only be filled in
  // the browser, see bccMInfoScript(); it is not part of P_SIGN.

  return {
    actionUrl: bccGatewayUrl(input.env),
    fields,
  };
}

export async function signBccRedirectToken(
  orderId: string,
  timestamp: string,
  secret: string,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`bcc-redirect:${orderId}:${timestamp}`),
  );
  return bytesToUpperHex(sig).toLowerCase();
}

export async function verifyBccRedirectToken(
  orderId: string,
  timestamp: string,
  token: string,
  secret: string,
): Promise<boolean> {
  if (!orderId || !timestamp || !token || !secret) return false;
  const expected = await signBccRedirectToken(orderId, timestamp, secret);
  return constantTimeEqualHex(expected, token);
}

export type ParsedBccWebhook = {
  providerEventId: string;
  eventType: string;
  bccOrderNumber: string;
  status: PaymentEventStatus;
  amountMinor: number;
  currency: string;
  rrn: string | null;
  intRef: string | null;
  approval: string | null;
  action: string;
  rc: string;
};

function parseBccPayloadMap(raw: string): Record<string, string> {
  const trimmed = raw.trim();
  if (trimmed.startsWith("{")) {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (v !== undefined && v !== null) out[k.toUpperCase()] = String(v);
    }
    return out;
  }
  const params = new URLSearchParams(trimmed);
  const out: Record<string, string> = {};
  for (const [k, v] of params.entries()) {
    out[k.toUpperCase()] = v;
  }
  return out;
}

/**
 * Verifies and parses an incoming BCC payment callback (URL-encoded POST or JSON).
 * Checks P_SIGN over standard BCC response MAC fields:
 * ACTION, RC, APPROVAL, AMOUNT, CURRENCY, ORDER, RRN, INT_REF, TERMINAL, TIMESTAMP, TRTYPE, NONCE
 */
export async function parseAndVerifyBccCallback(
  payload: string,
  env: OrbitaRuntimeEnv,
): Promise<ParsedBccWebhook> {
  const macKey = env.BCC_MAC_KEY?.trim() ?? "";
  if (!macKey) throw new Error("BCC_MAC_KEY_MISSING");

  let fields: Record<string, string>;
  try {
    fields = parseBccPayloadMap(payload);
  } catch {
    throw new Error("BCC_PAYLOAD_INVALID");
  }

  const pSign = (fields.P_SIGN ?? "").trim();
  if (!pSign) throw new Error("BCC_SIGNATURE_INVALID");

  const action = (fields.ACTION ?? "").trim();
  const rc = (fields.RC ?? "").trim();
  const approval = fields.APPROVAL ?? "";
  const amountStr = (fields.AMOUNT ?? "").trim();
  const currency = (fields.CURRENCY ?? "KZT").trim().toUpperCase();
  const orderNum = (fields.ORDER ?? "").trim();
  const rrn = fields.RRN ?? "";
  const intRef = fields.INT_REF ?? "";
  const terminal = (fields.TERMINAL ?? env.BCC_TERMINAL_ID ?? "").trim();
  const timestamp = (fields.TIMESTAMP ?? "").trim();
  const trtype = (fields.TRTYPE ?? "1").trim();
  const nonce = (fields.NONCE ?? "").trim();

  if (!orderNum || !amountStr || !action || !rc || !timestamp || !nonce) {
    throw new Error("BCC_PAYLOAD_INVALID");
  }

  const algo = bccMacAlgo(env);
  // BCC MPI callback signature order (with fallback to primary 8-field variant used by some terminals):
  const primaryMacFields = [action, rc, approval, amountStr, currency, orderNum, rrn, intRef, terminal, timestamp, trtype, nonce];
  const compactMacFields = [action, rc, approval, amountStr, currency, orderNum, rrn, intRef];

  const expectedPrimary = await computeBccPSign(primaryMacFields, macKey, algo);
  const expectedCompact = await computeBccPSign(compactMacFields, macKey, algo);

  if (!constantTimeEqualHex(pSign, expectedPrimary) && !constantTimeEqualHex(pSign, expectedCompact)) {
    throw new Error("BCC_SIGNATURE_INVALID");
  }

  const numericAmount = Number(amountStr);
  const amountMinor = Math.round(numericAmount * 100);
  if (!Number.isFinite(numericAmount) || !Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
    throw new Error("BCC_PAYLOAD_INVALID");
  }

  const isSuccess = action === "0" && (rc === "00" || rc === "0");
  let status: PaymentEventStatus;
  let eventType: string;

  if (trtype === "14" || trtype === "2" || trtype === "24") {
    status = isSuccess ? "REFUNDED" : "REFUND_FAILED";
    eventType = isSuccess ? "bcc.refund.succeeded" : "bcc.refund.failed";
  } else {
    status = isSuccess ? "PAID" : "PAYMENT_FAILED";
    eventType = isSuccess ? "bcc.payment.succeeded" : "bcc.payment.failed";
  }

  const providerEventId = `bcc_${trtype}_${orderNum}_${rrn || intRef || timestamp}_${action}_${rc}`;

  return {
    providerEventId,
    eventType,
    bccOrderNumber: orderNum,
    status,
    amountMinor,
    // The MAC is checked over the raw value; orders store the alphabetic code.
    currency: normalizeBccCurrency(currency),
    rrn: rrn || null,
    intRef: intRef || null,
    approval: approval || null,
    action,
    rc,
  };
}
