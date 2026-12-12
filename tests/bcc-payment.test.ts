import assert from "node:assert/strict";
import test from "node:test";

import {
  bccCurrencyField,
  normalizeBccCurrency,
  bccOrderNumberFromId,
  buildBccCheckoutForm,
  buildBccMacSource,
  bccNotifyUrl,
  computeBccPSign,
  formatBccMacField,
  isBccConfigured,
  normalizeBccClientIp,
  BCC_M_INFO_SCRIPT,
  parseAndVerifyBccCallback,
  signBccRedirectToken,
  verifyBccRedirectToken,
} from "@/lib/bcc-payment";
import { validatePaymentSnapshot } from "@/lib/payment-integrity";
import { isAllowedBccGatewayUrl } from "@/lib/payment-url";
import { contentSecurityPolicy, httpsRedirectFor } from "@/lib/security-headers";

const TEST_MAC_KEY = "00112233445566778899aabbccddeeff00112233";

test("BCC MAC field formatting and P_SIGN computation follow OpenWay MPI specification", async () => {
  assert.equal(formatBccMacField(""), "-");
  assert.equal(formatBccMacField(null), "-");
  assert.equal(formatBccMacField("5000.00"), "75000.00");
  assert.equal(formatBccMacField("KZT"), "3KZT");
  assert.equal(buildBccMacSource(["5000.00", "KZT", ""]), "75000.003KZT-");

  const sigSha1 = await computeBccPSign(["5000.00", "KZT", "100000123456"], TEST_MAC_KEY, "SHA-1");
  assert.match(sigSha1, /^[0-9A-F]{40}$/);

  const sigSha256 = await computeBccPSign(["5000.00", "KZT", "100000123456"], TEST_MAC_KEY, "SHA-256");
  assert.match(sigSha256, /^[0-9A-F]{64}$/);
});

test("BCC order number derivation and redirect token signing are deterministic", async () => {
  const bccOrder = bccOrderNumberFromId("ord_48a298ab756747e2a1254486");
  assert.match(bccOrder, /^[1-9]\d{11}$/);
  assert.equal(bccOrderNumberFromId("ord_48a298ab756747e2a1254486"), bccOrder);

  const ts = "20261020123000";
  const secret = "test-pdf-signing-secret";
  const token = await signBccRedirectToken("ord_123", ts, secret);
  assert.equal(await verifyBccRedirectToken("ord_123", ts, token, secret), true);
  assert.equal(await verifyBccRedirectToken("ord_124", ts, token, secret), false);
  assert.equal(await verifyBccRedirectToken("ord_123", ts, "00".repeat(32), secret), false);
});

test("BCC NOTIFY_URL always carries an explicit port and keeps the base path", () => {
  assert.equal(bccNotifyUrl("https://t-skills.kz"), "https://t-skills.kz:443/api/payments/webhook");
  assert.equal(bccNotifyUrl("https://t-skills.kz/"), "https://t-skills.kz:443/api/payments/webhook");
  assert.equal(bccNotifyUrl("https://t-skills.kz:443"), "https://t-skills.kz:443/api/payments/webhook");
  assert.equal(bccNotifyUrl("https://staging.t-skills.kz:8443"), "https://staging.t-skills.kz:8443/api/payments/webhook");
  assert.equal(bccNotifyUrl("https://example.kz/app/"), "https://example.kz:443/app/api/payments/webhook");
  assert.equal(bccNotifyUrl("http://127.0.0.1:3000"), "http://127.0.0.1:3000/api/payments/webhook");
  assert.equal(bccNotifyUrl("http://localhost"), "http://localhost/api/payments/webhook");
});

test("BCC gateway URL whitelist and configuration check", () => {
  assert.equal(isAllowedBccGatewayUrl("https://3dsecure.bcc.kz:5443/cgi-bin/cgi_link"), true);
  assert.equal(isAllowedBccGatewayUrl("https://test3ds.bcc.kz:5443/cgi-bin/cgi_link"), true);
  assert.equal(isAllowedBccGatewayUrl("http://3dsecure.bcc.kz/cgi-bin/cgi_link"), false);
  assert.equal(isAllowedBccGatewayUrl("https://evil.example.com/cgi-bin/cgi_link"), false);

  const env = {
    BCC_MERCHANT_ID: "12345678",
    BCC_TERMINAL_ID: "88888881",
    BCC_MAC_KEY: TEST_MAC_KEY,
    PDF_SIGNING_SECRET: "signing-secret",
  };
  assert.equal(isBccConfigured(env), true);
  assert.equal(isBccConfigured({ ...env, BCC_MAC_KEY: "not-hex" }), false);
});

test("buildBccCheckoutForm produces signed MPI form fields and parseAndVerifyBccCallback verifies callback", async () => {
  const env = {
    BCC_MERCHANT_ID: "12345678",
    BCC_TERMINAL_ID: "88888881",
    BCC_MERCH_NAME: "T-SKILLS.KZ",
    BCC_MAC_KEY: TEST_MAC_KEY,
    PDF_SIGNING_SECRET: "signing-secret",
  };
  const bccOrderNumber = bccOrderNumberFromId("ord_test_bcc_1");
  const form = await buildBccCheckoutForm({
    env,
    orderId: "ord_test_bcc_1",
    bccOrderNumber,
    amountMinor: 500000,
    currency: "KZT",
    customerEmail: "student@t-skills.kz",
    baseUrl: "https://t-skills.kz",
    timestamp: "20261020123000",
    clientIp: "203.0.113.7",
  });

  assert.equal(form.fields.CLIENT_IP, "203.0.113.7");
  assert.equal(form.fields.LANG, "ru");
  assert.match(form.fields.MERCH_RN_ID, /^[A-Z0-9]{16}$/);
  assert.equal(form.fields.M_INFO, undefined, "M_INFO is filled in the browser");
  assert.equal(form.actionUrl, "https://3dsecure.bcc.kz/webview");
  assert.equal(form.fields.AMOUNT, "5000.00");
  // BCC expects the ISO 4217 numeric code (KZT -> 398).
  assert.equal(form.fields.CURRENCY, "398");
  assert.equal(form.fields.ORDER, bccOrderNumber);
  assert.equal(form.fields.TRTYPE, "1");
  assert.match(form.fields.P_SIGN, /^[0-9A-F]{40}$/);
  assert.equal(form.fields.NOTIFY_URL, "https://t-skills.kz:443/api/payments/webhook");
  assert.equal(form.fields.MERCH_GMT, "0");

  // Simulate BCC callback for successful payment (ACTION=0, RC=00, TRTYPE=1)
  const callbackFields = {
    ACTION: "0",
    RC: "00",
    APPROVAL: "123456",
    AMOUNT: "5000.00",
    CURRENCY: "398",
    ORDER: bccOrderNumber,
    RRN: "629312345678",
    INT_REF: "ABCDEF123456",
    TERMINAL: "88888881",
    TIMESTAMP: "20261020123100",
    TRTYPE: "1",
    NONCE: form.fields.NONCE,
  };
  const callbackPSign = await computeBccPSign(
    [
      callbackFields.ACTION,
      callbackFields.RC,
      callbackFields.APPROVAL,
      callbackFields.AMOUNT,
      callbackFields.CURRENCY,
      callbackFields.ORDER,
      callbackFields.RRN,
      callbackFields.INT_REF,
      callbackFields.TERMINAL,
      callbackFields.TIMESTAMP,
      callbackFields.TRTYPE,
      callbackFields.NONCE,
    ],
    TEST_MAC_KEY,
    "SHA-1",
  );

  const body = new URLSearchParams({ ...callbackFields, P_SIGN: callbackPSign }).toString();
  const parsed = await parseAndVerifyBccCallback(body, env);
  assert.equal(parsed.status, "PAID");
  assert.equal(parsed.amountMinor, 500000);
  assert.equal(parsed.currency, "KZT");
  assert.equal(parsed.bccOrderNumber, bccOrderNumber);
  assert.equal(parsed.rrn, "629312345678");

  // Snapshot integrity check passes for BCC order
  assert.equal(
    validatePaymentSnapshot(
      {
        provider: "bcc",
        providerCheckoutId: bccOrderNumber,
        amountMinor: 500000,
        currency: "KZT",
        testId: "t-skills",
      },
      {
        providerCheckoutId: parsed.bccOrderNumber,
        amountMinor: parsed.amountMinor,
        currency: parsed.currency,
        testId: "t-skills",
        paymentStatus: "paid",
      },
    ),
    true,
  );

  // Tampered amount must fail P_SIGN verification
  const tamperedBody = new URLSearchParams({ ...callbackFields, AMOUNT: "100.00", P_SIGN: callbackPSign }).toString();
  await assert.rejects(() => parseAndVerifyBccCallback(tamperedBody, env), /BCC_SIGNATURE_INVALID/);
});

test("BCC currency code: numeric by default, alphabetic on request, callbacks normalised to the order currency", () => {
  assert.equal(bccCurrencyField({}, "KZT"), "398");
  assert.equal(bccCurrencyField({}, "kzt "), "398");
  assert.equal(bccCurrencyField({ BCC_CURRENCY_FORMAT: "alpha" }, "KZT"), "KZT");
  assert.equal(bccCurrencyField({}, "XYZ"), "XYZ");
  assert.equal(normalizeBccCurrency("398"), "KZT");
  assert.equal(normalizeBccCurrency("kzt"), "KZT");
  assert.equal(normalizeBccCurrency("840"), "USD");
});

test("plain HTTP is redirected to HTTPS except on loopback hosts", () => {
  const redirect = httpsRedirectFor(new Request("http://t-skills.kz/auth?mode=login"));
  assert.equal(redirect?.status, 308);
  assert.equal(redirect?.headers.get("Location"), "https://t-skills.kz/auth?mode=login");
  assert.equal(httpsRedirectFor(new Request("https://t-skills.kz/")), null);
  assert.equal(httpsRedirectFor(new Request("http://127.0.0.1:8799/")), null);
  assert.equal(httpsRedirectFor(new Request("http://localhost:3000/")), null);
  assert.equal(httpsRedirectFor(new Request("http://app.localhost:3000/")), null);
});

test("CSP form-action lets the redirect page post to BCC gateways on non-default ports", () => {
  const formAction = contentSecurityPolicy().split(";").map((d) => d.trim()).find((d) => d.startsWith("form-action ")) ?? "";
  assert.match(formAction, /https:\/\/test3ds\.bcc\.kz:\*/);
  assert.match(formAction, /https:\/\/3dsecure\.bcc\.kz:\*/);
});

test("normalizeBccClientIp keeps only real IP addresses", () => {
  assert.equal(normalizeBccClientIp("203.0.113.7"), "203.0.113.7");
  assert.equal(normalizeBccClientIp("203.0.113.7, 10.0.0.1"), "203.0.113.7");
  assert.equal(normalizeBccClientIp("2001:db8::1"), "2001:db8::1");
  assert.equal(normalizeBccClientIp("<script>"), null);
  assert.equal(normalizeBccClientIp("999.1.1.1"), null);
  assert.equal(normalizeBccClientIp(""), null);
  assert.equal(normalizeBccClientIp(null), null);
});

test("BCC M_INFO script encodes browser data as base64 JSON", () => {
  const appended: { name: string; value: string; type: string }[] = [];
  const form = {
    querySelector: () => null,
    appendChild: (el: { name: string; value: string; type: string }) => appended.push(el),
  };
  const sandbox = {
    window: { screen: { height: 1080, width: 1920, colorDepth: 24 } },
    navigator: { language: "ru-RU" },
    document: { createElement: () => ({ name: "", value: "", type: "" }) },
    TextEncoder,
    btoa,
    console,
  };
  const fill = new Function(...Object.keys(sandbox), `${BCC_M_INFO_SCRIPT}; return bccFillMInfo;`)(...Object.values(sandbox));
  fill(form);
  assert.equal(appended.length, 1);
  assert.equal(appended[0].name, "M_INFO");
  const info = JSON.parse(Buffer.from(appended[0].value, "base64").toString("utf8"));
  assert.equal(info.browserScreenHeight, "1080");
  assert.equal(info.browserScreenWidth, "1920");
  assert.equal(info.browserLanguage, "ru-RU");
});
