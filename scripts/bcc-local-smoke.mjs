// Local end-to-end check of the BCC payment flow against the built Worker
// (`npm run build` first). No bank is contacted: the script plays the bank's
// part by signing the NOTIFY_URL callback with a throw-away MAC key.
//
//   node scripts/bcc-local-smoke.mjs
//
// Covers: checkout -> signed redirect page (form fields, P_SIGN, CSP
// form-action) -> signed bank callback -> order PAID + entitlement, replay
// idempotency, tampered and failed callbacks.
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const root = process.cwd();
const port = Number(process.env.BCC_SMOKE_PORT ?? 8790);
const baseUrl = `http://127.0.0.1:${port}`;
const configPath = "dist/server/wrangler.json";
const stateDir = `.wrangler/bcc-smoke-${Date.now()}`;
const userId = `bcc_smoke_${Date.now()}`;
const macKey = randomBytes(20).toString("hex");
const terminal = "88888881";
const merchant = "00000001";
const gateway = "https://test3ds.bcc.kz:5445/cgi-bin/cgi_link";
const priceMinor = 1_000_000;

const checks = [];
function assert(condition, message) {
  if (!condition) throw new Error(`BCC_SMOKE_FAILED: ${message}`);
  checks.push(message);
}

function wrangler(args) {
  return execFileSync(process.execPath, ["--import", "./scripts/sites-env.mjs", "./node_modules/wrangler/bin/wrangler.js", ...args], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function d1(command) {
  const out = wrangler(["d1", "execute", "DB", "--local", "--config", configPath, "--persist-to", stateDir, "--json", "--command", command]);
  return JSON.parse(out.slice(out.indexOf("[")))[0].results;
}

function pSign(fields) {
  const source = fields.map((value) => (value ? `${String(value).length}${value}` : "-")).join("");
  return createHmac("sha1", Buffer.from(macKey, "hex")).update(source).digest("hex").toUpperCase();
}

const migrationsDir = mkdtempSync(join(tmpdir(), "bcc-smoke-"));
const migrationsFile = join(migrationsDir, "migrations.sql");
writeFileSync(migrationsFile, readdirSync("drizzle").filter((f) => /^\d+_.*\.sql$/.test(f)).sort().map((f) => readFileSync(`drizzle/${f}`, "utf8")).join("\n"));
wrangler(["d1", "execute", "DB", "--local", "--config", configPath, "--persist-to", stateDir, "--file", migrationsFile]);
const now = Date.now();
d1(`INSERT INTO users (id, email, full_name, locale, created_at, updated_at, deleted_at) VALUES ('${userId}', '${userId}@local.invalid', 'BCC Smoke', 'ru', ${now}, ${now}, NULL)`);

let output = "";
const vars = {
  APP_ENV: "development", ORBITA_ENV: "development", LEGAL_DOCUMENTS_APPROVED: "false",
  PAYMENTS_ENABLED: "true", ENTITLEMENT_MODE: "payment", PAYMENT_PROVIDER: "bcc",
  BCC_MERCHANT_ID: merchant, BCC_TERMINAL_ID: terminal, BCC_MAC_KEY: macKey, BCC_GATEWAY_URL: gateway,
  ASSESSMENT_PRICE_MINOR: String(priceMinor), PDF_SIGNING_SECRET: "bcc-smoke-signing",
  ORBITA_INTERNAL_TOKEN: "bcc-smoke-internal", AUTH_RATE_LIMIT_SECRET: "bcc-smoke-rate", AI_ENABLED: "false",
};
const server = spawn(process.execPath, [
  "--import", "./scripts/sites-env.mjs", "./node_modules/wrangler/bin/wrangler.js", "dev", "--config", configPath,
  "--local", "--persist-to", stateDir, "--ip", "127.0.0.1", "--inspector-port", "0", "--port", String(port),
  ...Object.entries(vars).flatMap(([key, value]) => ["--var", `${key}:${value}`]),
], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
server.stdout.on("data", (chunk) => { output += chunk; });
server.stderr.on("data", (chunk) => { output += chunk; });

const headers = { "x-orbita-preview-user": userId, origin: baseUrl, "Content-Type": "application/json" };

async function callback(fields) {
  const body = new URLSearchParams(fields).toString();
  const response = await fetch(`${baseUrl}/api/payments/webhook`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body });
  return { status: response.status, body: await response.json().catch(() => null) };
}

try {
  for (let attempt = 0; ; attempt += 1) {
    try { if ((await fetch(`${baseUrl}/api/health`)).status < 500) break; } catch { /* starting */ }
    if (attempt > 90) throw new Error(`BCC_SMOKE_SERVER_TIMEOUT\n${output.slice(-3000)}`);
    await delay(500);
  }

  const health = await (await fetch(`${baseUrl}/api/health`)).json();
  assert(health.paymentsEnabled === true, "payments are enabled in the local Worker");

  const checkout = await fetch(`${baseUrl}/api/checkout`, { method: "POST", headers: { ...headers, "Idempotency-Key": `${userId}:1` }, body: JSON.stringify({ test_id: "t-skills" }) });
  const order = await checkout.json();
  assert(checkout.status === 201 && order.status === "PAYMENT_PENDING", `checkout creates a pending order (HTTP ${checkout.status} ${JSON.stringify(order)})`);
  const checkoutUrl = new URL(order.checkout_url);
  assert(checkoutUrl.pathname === "/api/payments/bcc/redirect", "checkout points to the signed BCC redirect page");

  const redirect = await fetch(`${baseUrl}${checkoutUrl.pathname}${checkoutUrl.search}`);
  const html = await redirect.text();
  assert(redirect.status === 200, `redirect page renders (HTTP ${redirect.status})`);
  const action = html.match(/<form id="bcc-pay-form" method="POST" action="([^"]+)"/)?.[1]?.replaceAll("&amp;", "&");
  assert(action === gateway, "form posts to the configured BCC gateway");
  const form = Object.fromEntries([...html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"/g)].map((m) => [m[1], m[2].replaceAll("&amp;", "&")]));
  assert(form.CURRENCY === "398", "CURRENCY is the ISO numeric code 398");
  assert(form.AMOUNT === (priceMinor / 100).toFixed(2), "AMOUNT matches the price");
  assert(form.MERCHANT === merchant && form.TERMINAL === terminal && form.TRTYPE === "1", "MERCHANT, TERMINAL and TRTYPE are set");
  assert(/^\d{12}$/.test(form.ORDER), "ORDER is a 12-digit number");
  assert(form.NOTIFY_URL === `${baseUrl}/api/payments/webhook`, "NOTIFY_URL points to the webhook");
  assert(/^[A-Z0-9]{16}$/.test(form.MERCH_RN_ID ?? ""), "MERCH_RN_ID is 16 alphanumerics");
  assert(form.LANG === "ru", "LANG is set");
  assert(html.includes("bccFillMInfo(bccForm)"), "page fills M_INFO before submitting");
  const expectedSign = pSign([form.AMOUNT, form.CURRENCY, form.ORDER, form.MERCHANT, form.TERMINAL, form.MERCH_GMT, form.TIMESTAMP, form.TRTYPE, form.NONCE]);
  assert(form.P_SIGN === expectedSign, "P_SIGN matches an independent HMAC-SHA1 over the MPI field order");
  const csp = redirect.headers.get("content-security-policy") ?? "";
  const formAction = csp.split(";").map((d) => d.trim()).find((d) => d.startsWith("form-action ")) ?? "";
  assert(/https:\/\/test3ds\.bcc\.kz:\*/.test(formAction), "CSP form-action allows the gateway port");
  const scriptNonce = html.match(/<script nonce="([^"]+)"/)?.[1];
  assert(scriptNonce && csp.includes(`'nonce-${scriptNonce}'`), "auto-submit script carries the CSP nonce");

  const success = {
    ACTION: "0", RC: "00", APPROVAL: "123456", AMOUNT: form.AMOUNT, CURRENCY: "398", ORDER: form.ORDER,
    RRN: "629312345678", INT_REF: "ABCDEF123456", TERMINAL: terminal, TIMESTAMP: form.TIMESTAMP, TRTYPE: "1", NONCE: form.NONCE,
  };
  const signedSuccess = { ...success, P_SIGN: pSign(Object.values(success)) };

  const paymentState = async (orderId, extra = "") => (await (await fetch(`${baseUrl}/thank-you?order_id=${encodeURIComponent(orderId)}${extra}`, { headers: { "x-orbita-preview-user": userId } })).text()).match(/data-payment-state="(\w+)"/)?.[1];
  assert(await paymentState(order.order_id) === "pending", "before the bank confirms, the return page says the payment is being checked (not paid)");
  assert(await paymentState(order.order_id, "&check=15") === "failed", "an order the bank never confirmed ends as not paid");
  assert(await paymentState("ord_someone_else") === "failed", "another or unknown order never shows as paid");

  const tampered = await callback({ ...signedSuccess, AMOUNT: "1.00" });
  assert(tampered.status === 400 && tampered.body?.error === "BCC_SIGNATURE_INVALID", "tampered callback is rejected");

  const paid = await callback(signedSuccess);
  assert(paid.status === 200 && paid.body?.status === "PAID", `signed success callback marks the order PAID (${JSON.stringify(paid.body)})`);
  const replay = await callback(signedSuccess);
  assert(replay.status === 200 && replay.body?.duplicate === true, "replayed callback is idempotent");

  const [row] = d1(`SELECT status, currency, amount_minor, provider, provider_payment_id FROM orders WHERE id = '${order.order_id}'`);
  assert(row?.status === "PAID" && row.currency === "KZT" && row.provider === "bcc" && row.provider_payment_id === "629312345678", "order row is PAID in KZT with the bank RRN");
  const entitlements = d1(`SELECT status FROM entitlements WHERE order_id = '${order.order_id}'`);
  assert(entitlements.length === 1 && entitlements[0].status === "ACTIVE", "exactly one active entitlement is granted");

  const assessment = await fetch(`${baseUrl}/api/assessments`, { method: "POST", headers, body: JSON.stringify({ test_id: "t-skills" }) });
  assert(assessment.status === 201, `paid user can start the test (HTTP ${assessment.status})`);

  const thankYou = await fetch(`${baseUrl}/thank-you?order_id=${encodeURIComponent(order.order_id)}`, { headers: { "x-orbita-preview-user": userId } });
  assert(thankYou.status === 200 && (await thankYou.text()).includes('data-payment-state="success"'), "after the signed confirmation the return page says paid");

  // A declined payment for a second order must not grant access.
  const second = await (await fetch(`${baseUrl}/api/checkout`, { method: "POST", headers: { ...headers, "Idempotency-Key": `${userId}:2` }, body: JSON.stringify({ test_id: "t-skills" }) })).json();
  if (second.checkout_url) {
    const secondUrl = new URL(second.checkout_url);
    const secondHtml = await (await fetch(`${baseUrl}${secondUrl.pathname}${secondUrl.search}`)).text();
    const secondForm = Object.fromEntries([...secondHtml.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"/g)].map((m) => [m[1], m[2]]));
    const declined = { ACTION: "2", RC: "05", APPROVAL: "", AMOUNT: secondForm.AMOUNT, CURRENCY: "398", ORDER: secondForm.ORDER, RRN: "", INT_REF: "", TERMINAL: terminal, TIMESTAMP: secondForm.TIMESTAMP, TRTYPE: "1", NONCE: secondForm.NONCE };
    const failed = await callback({ ...declined, P_SIGN: pSign(Object.values(declined)) });
    const [secondRow] = d1(`SELECT status FROM orders WHERE id = '${second.order_id}'`);
    assert(failed.status === 200 && secondRow?.status !== "PAID" && d1(`SELECT id FROM entitlements WHERE order_id = '${second.order_id}'`).length === 0, `declined callback grants nothing (order ${secondRow?.status})`);
    assert(await paymentState(second.order_id) === "failed", "after a declined payment the return page says not paid");
  } else {
    checks.push(`second checkout not offered (${JSON.stringify(second)})`);
  }

  for (const check of checks) console.log(`ok - ${check}`);
  console.log(`BCC_LOCAL_SMOKE=PASS checks=${checks.length}`);
} catch (error) {
  for (const check of checks) console.log(`ok - ${check}`);
  console.error(error instanceof Error ? error.message : error);
  console.error(output.slice(-3000));
  process.exitCode = 1;
} finally {
  server.kill("SIGTERM");
}
