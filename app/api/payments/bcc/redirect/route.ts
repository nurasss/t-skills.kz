import { NextResponse } from "next/server";

import { getRuntimeEnv } from "@/db";
import { trustedAppBaseUrl } from "@/lib/app-auth";
import {
  BCC_M_INFO_SCRIPT,
  bccOrderNumberFromId,
  buildBccCheckoutForm,
  isBccConfigured,
  verifyBccRedirectToken,
} from "@/lib/bcc-payment";
import { getOrderForBccRedirect } from "@/lib/durable-store";

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const orderId = (url.searchParams.get("order_id") ?? "").trim();
  const timestamp = (url.searchParams.get("ts") ?? "").trim();
  const sig = (url.searchParams.get("sig") ?? "").trim();

  const runtimeEnv = getRuntimeEnv();
  const secret = runtimeEnv.PDF_SIGNING_SECRET?.trim() ?? "";
  if (!orderId || !/^\d{14}$/.test(timestamp) || !sig || !secret) {
    return NextResponse.json({ error: "BCC_REDIRECT_INVALID" }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }

  const validToken = await verifyBccRedirectToken(orderId, timestamp, sig, secret);
  if (!validToken) {
    return NextResponse.json({ error: "BCC_REDIRECT_SIGNATURE_INVALID" }, { status: 403, headers: { "Cache-Control": "no-store" } });
  }

  if (!isBccConfigured(runtimeEnv)) {
    return NextResponse.json({ error: "BCC_CONFIG_MISSING" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }

  const order = await getOrderForBccRedirect(orderId);
  if (!order || order.provider.trim().toLowerCase() !== "bcc") {
    return NextResponse.json({ error: "ORDER_NOT_FOUND" }, { status: 404, headers: { "Cache-Control": "no-store" } });
  }

  if (order.status === "PAID") {
    const baseUrl = trustedAppBaseUrl(request);
    return NextResponse.redirect(`${baseUrl}/thank-you?order_id=${encodeURIComponent(order.id)}`, 302);
  }

  if (order.status !== "PAYMENT_PENDING") {
    return NextResponse.json({ error: "ORDER_NOT_PAYABLE" }, { status: 409, headers: { "Cache-Control": "no-store" } });
  }

  const bccOrderNumber = order.provider_checkout_id || bccOrderNumberFromId(order.id);
  const baseUrl = trustedAppBaseUrl(request);
  const formSpec = await buildBccCheckoutForm({
    env: runtimeEnv,
    orderId: order.id,
    bccOrderNumber,
    amountMinor: order.amount_minor,
    currency: order.currency,
    customerEmail: order.email,
    baseUrl,
    timestamp,
    clientIp: request.headers.get("cf-connecting-ip"),
  });

  const cspHeader = request.headers.get("content-security-policy") || "";
  const nonceMatch = cspHeader.match(/'nonce-([^']+)'/);
  const nonce = nonceMatch ? nonceMatch[1] : "";

  const hiddenInputs = Object.entries(formSpec.fields)
    .map(([name, val]) => `<input type="hidden" name="${escapeHtmlAttr(name)}" value="${escapeHtmlAttr(val)}" />`)
    .join("\n      ");

  const amountFormatted = formSpec.fields.AMOUNT ? `${formSpec.fields.AMOUNT} ₸` : "";

  const html = `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Переход к оплате · Банк ЦентрКредит · T-Skills</title>
  <style>
    body { margin: 0; font-family: "Inter Tight", -apple-system, BlinkMacSystemFont, sans-serif; background: #ffffff; color: #111111; display: flex; min-height: 100vh; align-items: center; justify-content: center; padding: 24px; box-sizing: border-box; }
    .card { max-width: 460px; width: 100%; padding: 38px 36px; background: #ffffff; border: 1px solid #e5e5e5; border-radius: 16px; box-shadow: 0 12px 32px -4px rgba(0, 35, 18, 0.05); box-sizing: border-box; }
    .badge { display: inline-flex; align-items: center; gap: 8px; background: #e6f5ed; border: 1px solid rgba(0, 122, 62, 0.18); border-radius: 999px; color: #007a3e; font-family: ui-monospace, SFMono-Regular, monospace; font-size: 11px; letter-spacing: 0.12em; padding: 6px 12px; text-transform: uppercase; margin-bottom: 18px; }
    .dot { width: 7px; height: 7px; border-radius: 50%; background: #009d4e; }
    h1 { font-size: 24px; font-weight: 400; letter-spacing: -0.02em; line-height: 1.2; margin: 0 0 12px; }
    p { font-size: 15px; color: #555555; line-height: 1.6; margin: 0 0 24px; }
    button { width: 100%; background: #007a3e; color: #ffffff; border: 1px solid #007a3e; border-radius: 12px; padding: 14px 22px; font-size: 15px; font-weight: 500; cursor: pointer; transition: background 0.15s ease; }
    button:hover { background: #006634; }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge"><span class="dot"></span>BCC · 3-D SECURE</div>
    <h1>Переход на защищённую страницу Банка ЦентрКредит…</h1>
    <p>Сейчас откроется шлюз оплаты. Если автоматический переход не сработал, нажмите кнопку ниже:</p>
    <form id="bcc-pay-form" method="POST" action="${escapeHtmlAttr(formSpec.actionUrl)}">
      ${hiddenInputs}
      <button type="submit" id="bcc-submit-btn">Перейти к оплате ${escapeHtmlAttr(amountFormatted)} →</button>
    </form>
  </div>
  <script${nonce ? ` nonce="${escapeHtmlAttr(nonce)}"` : ""}>
    ${BCC_M_INFO_SCRIPT}
    try {
      var bccForm = document.getElementById("bcc-pay-form");
      bccForm.addEventListener("submit", function () { bccFillMInfo(bccForm); });
      bccFillMInfo(bccForm);
      bccForm.submit();
    } catch (e) {
      console.error(e);
    }
  </script>
</body>
</html>`;

  return new NextResponse(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
