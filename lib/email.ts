import { getRuntimeEnv } from "@/db";
import { isLocalAuthEnvironment } from "@/lib/auth-utils";

export class EmailDeliveryError extends Error {
  constructor(message = "Email delivery failed") {
    super(message);
    this.name = "EmailDeliveryError";
  }
}

function escapeHtml(value: string) {
  return value.replace(/[&<>'"]/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "'": "&#39;",
    '"': "&quot;",
  })[character] ?? character);
}

export async function sendTransactionalEmail(input: {
  to: string;
  subject: string;
  text: string;
  actionLabel: string;
  actionUrl: string;
}) {
  const env = getRuntimeEnv();
  let actionUrl: URL;
  try {
    actionUrl = new URL(input.actionUrl);
  } catch {
    throw new EmailDeliveryError("Transactional email action URL is invalid.");
  }
  if (!['http:', 'https:'].includes(actionUrl.protocol) || (!isLocalAuthEnvironment(env) && actionUrl.protocol !== "https:")) {
    throw new EmailDeliveryError("Transactional email action URL is invalid.");
  }
  if (actionUrl.searchParams.has("token") || actionUrl.searchParams.has("invite_token")) {
    throw new EmailDeliveryError("One-time email tokens must not be placed in query parameters.");
  }
  const configuredBase = env.APP_BASE_URL?.trim();
  if (configuredBase) {
    try {
      if (actionUrl.origin !== new URL(configuredBase).origin) throw new EmailDeliveryError("Transactional email action URL has an untrusted origin.");
    } catch (error) {
      if (error instanceof EmailDeliveryError) throw error;
      throw new EmailDeliveryError("Transactional email action URL has an invalid origin.");
    }
  }
  const from = env.EMAIL_FROM?.trim();
  if (!from) {
    if (isLocalAuthEnvironment(env)) return { delivered: false };
    throw new EmailDeliveryError("Transactional email is not configured.");
  }
  const provider = (env.EMAIL_PROVIDER ?? "resend").trim().toLowerCase();
  const textBody = `${input.text}\n\n${input.actionLabel}: ${actionUrl.toString()}`;
  const htmlBody = `<p>${escapeHtml(input.text).replaceAll("\n", "<br />")}</p><p><a href="${escapeHtml(actionUrl.toString())}">${escapeHtml(input.actionLabel)}</a></p>`;
  if (provider === "smtp") {
    return sendViaSmtp({ from, replyTo: env.EMAIL_REPLY_TO?.trim() || undefined, ...input, textBody, htmlBody });
  }
  const apiKey = env.RESEND_API_KEY?.trim();
  if (!apiKey) {
    if (isLocalAuthEnvironment(env)) return { delivered: false };
    throw new EmailDeliveryError("Transactional email is not configured.");
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  let response: Response;
  try {
    response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      signal: controller.signal,
      body: JSON.stringify({
        from,
        to: [input.to],
        reply_to: env.EMAIL_REPLY_TO?.trim() || undefined,
        subject: input.subject,
        text: textBody,
        html: htmlBody,
      }),
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    console.error("resend_fetch_failed", { reason });
    throw new EmailDeliveryError(reason);
  } finally {
    clearTimeout(timeout);
  }
  if (!response.ok) {
    const errorBody = await response.text().catch(() => "");
    console.error("resend_response_error", { status: response.status, body: errorBody });
    throw new EmailDeliveryError(`Resend HTTP ${response.status}`);
  }
  return { delivered: true };
}

async function sendViaSmtp(input: {
  from: string;
  replyTo?: string;
  to: string;
  subject: string;
  textBody: string;
  htmlBody: string;
}) {
  const env = getRuntimeEnv();
  const { default: nodemailer } = await import("nodemailer");
  const port = Number(env.SMTP_PORT ?? 25);
  const secure = env.SMTP_SECURE === "true" || port === 465;
  const user = env.SMTP_USER?.trim();
  const pass = env.SMTP_PASS?.trim();
  const transporter = nodemailer.createTransport({
    host: env.SMTP_HOST?.trim() || "127.0.0.1",
    port,
    secure,
    ...(user && pass ? { auth: { user, pass } } : {}),
    // Локальный relay (loopback/docker-bridge) со snakeoil-сертификатом:
    // шифрование оппортунистическое, проверку имени отключаем только здесь.
    tls: { rejectUnauthorized: false },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
  });
  try {
    await transporter.sendMail({
      from: input.from,
      to: input.to,
      replyTo: input.replyTo,
      subject: input.subject,
      text: input.textBody,
      html: input.htmlBody,
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const code = (error as { code?: string })?.code;
    console.error("sendViaSmtp_failed", { reason, code });
    throw new EmailDeliveryError(reason);
  } finally {
    transporter.close();
  }
  return { delivered: true };
}
