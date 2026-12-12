import Link from "next/link";
import type { Metadata } from "next";

import { requireAppUser } from "@/app/app-auth";
import { BrandIcon } from "@/app/brand/brand-icon";
import { getViewerOrderStatus } from "@/lib/durable-store";

export const metadata: Metadata = {
  title: "Статус оплаты · T-Skills",
  description: "Статус платежа T-Skills.",
  alternates: { canonical: "/thank-you" },
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

/** The bank may confirm a little after the buyer returns: re-check a few times. */
const PENDING_REFRESH_SECONDS = 4;
const PENDING_MAX_CHECKS = 15;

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
    pending: {
      h1: "Проверяем оплату…",
      body: "Ждём подтверждения от банка. Страница обновится сама.",
      primary: "Перейти в кабинет",
      secondary: "Нужна помощь?",
    },
    failed: {
      h1: "Оплата не прошла",
      body: "Банк не подтвердил платёж, доступ не открыт. Если на странице банка была ошибка, деньги не списаны. Попробуйте ещё раз или другой картой.",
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
    pending: {
      h1: "Төлемді тексеріп жатырмыз…",
      body: "Банктің растауын күтудеміз. Бет өзі жаңарады.",
      primary: "Кабинетке өту",
      secondary: "Көмек керек пе?",
    },
    failed: {
      h1: "Төлем өтпеді",
      body: "Банк төлемді растамады, қолжетімділік ашылмады. Банк бетінде қате болса, ақша есептен шығарылмаған. Қайталап көріңіз немесе басқа картаны қолданыңыз.",
      primary: "Қайта көру",
      secondary: "Көмек керек пе?",
    },
  },
} as const;

type SearchParams = { lang?: string; order_id?: string; check?: string };

export default async function ThankYouPage({ searchParams }: { searchParams?: SearchParams | Promise<SearchParams> }) {
  const params = (await Promise.resolve(searchParams)) ?? {};
  const kk = params.lang === "kk";
  const orderId = (params.order_id ?? "").trim();
  const check = Math.max(0, Math.min(PENDING_MAX_CHECKS, Number.parseInt(params.check ?? "0", 10) || 0));
  const viewer = await requireAppUser(`/thank-you?order_id=${encodeURIComponent(orderId)}`);

  // The result comes only from the order recorded by the bank's signed
  // notification, never from the URL the buyer returns with.
  const order = orderId && orderId.length <= 80 ? await getViewerOrderStatus(viewer.userId, orderId) : null;
  const paid = Boolean(order && (order.status === "PAID" || Number(order.entitled) === 1));
  const waiting = Boolean(order && !paid && order.status === "PAYMENT_PENDING" && check < PENDING_MAX_CHECKS);
  const state: "success" | "pending" | "failed" = paid ? "success" : waiting ? "pending" : "failed";

  const t = kk ? THANK_T.kk : THANK_T.ru;
  const copy = t[state];
  const orderQuery = orderId ? `order_id=${encodeURIComponent(orderId)}` : "";
  const toggleLangHref = `/thank-you?lang=${kk ? "ru" : "kk"}${orderQuery ? `&${orderQuery}` : ""}`;
  const nextCheckHref = `/thank-you?${orderQuery}&check=${check + 1}${kk ? "&lang=kk" : ""}`;
  const primaryHref = state === "failed" ? `/checkout/${encodeURIComponent(order?.test_id ?? "t-skills")}` : "/account";

  return (
    <div className="orbita-app not-found-shell">
      {state === "pending" ? <meta httpEquiv="refresh" content={`${PENDING_REFRESH_SECONDS};url=${nextCheckHref}`} /> : null}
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
        <div className="not-found-card" data-payment-state={state}>
          {state === "failed" ? (
            <div className="not-found-icon failed" aria-hidden="true">
              <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </div>
          ) : state === "pending" ? (
            <div className="not-found-icon" aria-hidden="true">
              <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="9" />
                <polyline points="12 7 12 12 15 14" />
              </svg>
            </div>
          ) : (
            <div className="not-found-icon" aria-hidden="true">
              <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="20 6 9 17 4 12" />
              </svg>
            </div>
          )}
          <h1 role={state === "pending" ? "status" : undefined}>{copy.h1}</h1>
          <p>{copy.body}</p>
          <div className="not-found-actions">
            <Link className="not-found-primary" href={primaryHref}>
              {copy.primary}
            </Link>
            <Link href="/support">{copy.secondary}</Link>
          </div>
        </div>
      </main>
    </div>
  );
}
