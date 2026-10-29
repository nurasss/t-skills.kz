import Link from "next/link";
import type { Metadata } from "next";

import { BrandIcon } from "@/app/brand/brand-icon";

export const metadata: Metadata = {
  title: "Статус оплаты · T-Skills",
  description: "Статус платежа T-Skills.",
  alternates: { canonical: "/thank-you" },
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

const THANK_T = {
  ru: {
    caption: "Профиль ваших сильных сторон",
    home: "На главную",
    success: {
      h1: "Оплата прошла",
      body: "Доступ к оценке открыт в вашем личном кабинете.",
      primary: "Перейти в кабинет",
      secondary: "Нужна помощь?",
    },
    failed: {
      h1: "Оплата не прошла",
      body: "Повторите попытку позже или выберите другой способ оплаты.",
      primary: "Попробовать снова",
      secondary: "Нужна помощь?",
    },
  },
  kk: {
    caption: "Мықты жақтарыңыздың бейіні",
    home: "Басты бетке",
    success: {
      h1: "Төлем өтті",
      body: "Бағалауға қолжетімділік жеке кабинетіңізде ашылды.",
      primary: "Кабинетке өту",
      secondary: "Көмек керек пе?",
    },
    failed: {
      h1: "Төлем өтпеді",
      body: "Әрекетті кейінірек қайталаңыз немесе басқа төлем әдісін таңдаңыз.",
      primary: "Қайта көру",
      secondary: "Көмек керек пе?",
    },
  },
} as const;

function isFailedStatus(status?: string, error?: string): boolean {
  const s = (status ?? error ?? "").trim().toLowerCase();
  return s === "failed" || s === "fail" || s === "error" || s === "declined" || s === "cancelled" || s === "canceled" || s === "1";
}

export default async function ThankYouPage({
  searchParams,
}: {
  searchParams?: { lang?: string; status?: string; error?: string } | Promise<{ lang?: string; status?: string; error?: string }>;
}) {
  const params = await Promise.resolve(searchParams);
  const kk = params?.lang === "kk";
  const failed = isFailedStatus(params?.status, params?.error);
  const t = kk ? THANK_T.kk : THANK_T.ru;
  const copy = failed ? t.failed : t.success;
  const statusQuery = failed ? "&status=failed" : "";
  const toggleLangHref = kk ? `/thank-you?lang=ru${statusQuery}` : `/thank-you?lang=kk${statusQuery}`;

  return (
    <div className="orbita-app not-found-shell">
      <header className="orbita-header">
        <Link className="orbita-brand" href="/" style={{ textDecoration: "none" }}>
          <BrandIcon size={30} />
          <span>
            <span className="brand-name">T-Skills</span>
            <span className="brand-caption">{t.caption}</span>
          </span>
        </Link>
        <span />
        <span className="header-actions">
          <Link className="nav-link" href={toggleLangHref}>
            {kk ? "RU" : "ҚЗ"}
          </Link>
          <Link className="nav-link" href="/">
            {t.home}
          </Link>
        </span>
      </header>
      <main className="not-found-page">
        <div className="not-found-card">
          {failed ? (
            <div className="not-found-icon failed" aria-hidden="true">
              <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </div>
          ) : (
            <div className="not-found-icon" aria-hidden="true">
              <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="20 6 9 17 4 12" />
              </svg>
            </div>
          )}
          <h1>{copy.h1}</h1>
          <p>{copy.body}</p>
          <div className="not-found-actions">
            <Link className="not-found-primary" href="/account">
              {copy.primary}
            </Link>
            <Link href="/support">{copy.secondary}</Link>
          </div>
        </div>
      </main>
    </div>
  );
}
