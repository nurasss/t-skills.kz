import { getRuntimeEnv } from "@/db";
import { isLocalAuthEnvironment } from "@/lib/auth-utils";
import { LOGO_PNG_BASE64 } from "@/lib/email-assets";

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

export function buildEmailHtml(params: {
  subject: string;
  text: string;
  actionLabel: string;
  actionUrl: string;
  baseUrl: string;
  supportContact?: string;
  legalEntityName?: string;
  inlineLogo?: boolean;
}) {
  const { subject, text, actionLabel, actionUrl, baseUrl, supportContact, legalEntityName, inlineLogo = true } = params;
  const isKk = subject.includes("үшін") || text.includes("растаңыз") || text.includes("қалпына келтіру");

  const strings = isKk
    ? {
        fallbackHint: "Егер батырма жұмыс істемесе, мына сілтемені браузерге көшіріп қойыңыз:",
        ignoreHint: "Егер сіз бұл әрекетті T-Skills платформасында сұрамасаңыз, бұл хатты елемеңіз — аккаунтыңыз қауіпсіз.",
        platformTagline: "Таланттарды бағалау және кәсіби бағдар беру платформасы",
        rights: "Барлық құқықтар қорғалған.",
        supportLabel: "Қолдау қызметі:",
      }
    : {
        fallbackHint: "Если кнопка выше не нажимается, скопируйте эту ссылку в браузер:",
        ignoreHint: "Если вы не совершали это действие на платформе T-Skills, просто проигнорируйте это письмо — ваш аккаунт в безопасности.",
        platformTagline: "Платформа оценки талантов и профориентации",
        rights: "Все права защищены.",
        supportLabel: "Служба поддержки:",
      };

  const logoSrc = inlineLogo ? "cid:tskills-logo" : `${baseUrl.replace(/\/+$/, "")}/brand/t-skills-logo.png`;
  const actionUrlHref = escapeHtml(actionUrl);
  const formattedText = escapeHtml(text).replaceAll("\n", "<br />");
  const preheaderText = escapeHtml(text.slice(0, 150));
  const contactEmail = escapeHtml(supportContact || "t.skills.kz@gmail.com");
  const legalInfo = legalEntityName ? escapeHtml(legalEntityName) : "T-Skills, Казахстан";

  return `<!DOCTYPE html>
<html lang="${isKk ? "kk" : "ru"}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="X-UA-Compatible" content="IE=edge" />
  <title>${escapeHtml(subject)}</title>
  <style type="text/css">
    body, table, td, a { -webkit-text-size-adjust: 100%; -ms-text-size-adjust: 100%; }
    table, td { mso-table-lspace: 0pt; mso-table-rspace: 0pt; }
    img { -ms-interpolation-mode: bicubic; border: 0; outline: none; text-decoration: none; }
    a[x-apple-data-detectors] { color: inherit !important; text-decoration: none !important; }
    @media only screen and (max-width: 600px) {
      .email-card { padding: 28px 20px !important; }
      .email-header { padding-bottom: 20px !important; }
      .email-btn { width: 100% !important; text-align: center !important; }
    }
  </style>
</head>
<body style="margin: 0; padding: 0; background-color: #F8F7F4; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; color: #1F2724; -webkit-font-smoothing: antialiased;">
  <!-- Preview Text Spoofer -->
  <div style="display: none; max-height: 0px; overflow: hidden; font-size: 1px; line-height: 1px; color: #fff; opacity: 0;">
    ${preheaderText}
  </div>

  <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="background-color: #F8F7F4; padding: 36px 12px;">
    <tr>
      <td align="center">
        <!-- Container -->
        <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="max-width: 540px; margin: 0 auto;">
          
          <!-- Card -->
          <tr>
            <td class="email-card" style="background-color: #ffffff; border-radius: 18px; border: 1px solid #ECE7DE; box-shadow: 0 4px 20px rgba(0, 0, 0, 0.03); padding: 36px 36px 32px; text-align: left;">
              
              <!-- Brand Lockup -->
              <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" class="email-header" style="padding-bottom: 24px;">
                <tr>
                  <td align="left" style="vertical-align: middle;">
                    <a href="${escapeHtml(baseUrl)}" target="_blank" style="text-decoration: none; display: inline-block;">
                      <img src="${logoSrc}" width="160" height="44" alt="T-Skills" style="display: block; width: 160px; height: auto; border: 0; outline: none; text-decoration: none;" />
                    </a>
                  </td>
                </tr>
              </table>

              <!-- Divider -->
              <div style="height: 1px; background-color: #F2EFE9; margin-bottom: 28px; line-height: 1px; font-size: 1px;">&nbsp;</div>

              <!-- Title -->
              <h1 style="margin: 0 0 16px; font-size: 22px; font-weight: 600; line-height: 1.3; color: #1F2724; letter-spacing: -0.015em;">
                ${escapeHtml(subject)}
              </h1>

              <!-- Message Body -->
              <p style="margin: 0 0 28px; font-size: 15px; line-height: 1.6; color: #4A5550;">
                ${formattedText}
              </p>

              <!-- Primary Action Button -->
              <table role="presentation" border="0" cellpadding="0" cellspacing="0" style="margin: 0 0 32px 0;">
                <tr>
                  <td align="center" bgcolor="#00754A" style="border-radius: 10px; background-color: #00754A;">
                    <a href="${actionUrlHref}" target="_blank" class="email-btn" style="display: inline-block; padding: 14px 32px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 15px; font-weight: 600; color: #ffffff; text-decoration: none; border-radius: 10px; -webkit-text-size-adjust: none;">
                      ${escapeHtml(actionLabel)}
                    </a>
                  </td>
                </tr>
              </table>

              <!-- Fallback Direct Link Box -->
              <div style="background-color: #FAF9F6; border: 1px solid #EFECE6; border-radius: 10px; padding: 14px 16px; margin: 0 0 24px 0;">
                <p style="margin: 0 0 6px; font-size: 12px; line-height: 1.5; color: #64746B; font-weight: 500;">
                  ${strings.fallbackHint}
                </p>
                <p style="margin: 0; font-size: 12px; line-height: 1.4; word-break: break-all;">
                  <a href="${actionUrlHref}" target="_blank" style="color: #00754A; text-decoration: underline;">
                    ${escapeHtml(actionUrl)}
                  </a>
                </p>
              </div>

              <!-- Security Notice -->
              <p style="margin: 0; font-size: 12px; line-height: 1.5; color: #8C9690;">
                ${strings.ignoreHint}
              </p>

            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="padding: 24px 16px 0; text-align: center; font-size: 12px; line-height: 1.6; color: #8C9690;">
              <p style="margin: 0 0 4px; font-weight: 600; color: #4A5550; letter-spacing: 0.02em;">
                T-Skills · ${strings.platformTagline}
              </p>
              <p style="margin: 0 0 4px;">
                ${legalInfo}
              </p>
              <p style="margin: 0;">
                ${strings.supportLabel} <a href="mailto:${contactEmail}" style="color: #00754A; text-decoration: none; font-weight: 500;">${contactEmail}</a>
              </p>
              <p style="margin: 10px 0 0; font-size: 11px; color: #A6AFA9;">
                © ${new Date().getFullYear()} T-Skills. ${strings.rights}
              </p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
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
  // Local smoke tests read one-time links from the Worker log; this provider is
  // refused anywhere but a local development environment.
  if ((env.EMAIL_PROVIDER ?? "").trim().toLowerCase() === "log" && isLocalAuthEnvironment(env)) {
    console.log(`LOCAL_EMAIL ${JSON.stringify({ to: input.to, subject: input.subject, action_url: actionUrl.toString() })}`);
    return { delivered: true };
  }
  const from = env.EMAIL_FROM?.trim();
  if (!from) {
    if (isLocalAuthEnvironment(env)) return { delivered: false };
    throw new EmailDeliveryError("Transactional email is not configured.");
  }
  const provider = (env.EMAIL_PROVIDER ?? "resend").trim().toLowerCase();
  const textBody = `${input.text}\n\n${input.actionLabel}: ${actionUrl.toString()}`;
  const htmlBody = buildEmailHtml({
    subject: input.subject,
    text: input.text,
    actionLabel: input.actionLabel,
    actionUrl: actionUrl.toString(),
    baseUrl: configuredBase || "https://t-skills.kz",
    supportContact: env.SUPPORT_CONTACT?.trim(),
    legalEntityName: env.LEGAL_ENTITY_NAME?.trim(),
  });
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
      headers: {
        "Auto-Submitted": "auto-generated",
        "X-Auto-Response-Suppress": "All",
        "Precedence": "bulk",
      },
      attachments: [
        {
          filename: "logo.png",
          content: Buffer.from(LOGO_PNG_BASE64, "base64"),
          cid: "tskills-logo",
          contentDisposition: "inline",
        },
      ],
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
