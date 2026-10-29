import Link from "next/link";
import type { Metadata } from "next";

import { BrandIcon } from "@/app/brand/brand-icon";

export const metadata: Metadata = {
  title: "Страница не найдена · T-Skills",
  description: "Запрошенная страница T-Skills не найдена.",
};

export default function NotFound() {
  return (
    <div className="orbita-app not-found-shell">
      <header className="orbita-header">
        <Link className="orbita-brand" href="/" style={{ textDecoration: "none" }}>
          <BrandIcon size={30} />
          <span>
            <span className="brand-name">T-Skills</span>
            <span className="brand-caption">Профиль ваших сильных сторон</span>
          </span>
        </Link>
        <span />
        <span className="header-actions">
          <Link className="nav-link" href="/">
            На главную
          </Link>
        </span>
      </header>
      <main className="not-found-page">
        <div className="not-found-card">
          <span className="eyebrow not-found-badge neutral">
            <span className="not-found-badge-dot" aria-hidden="true" />
            404 · НЕ НАЙДЕНО
          </span>
          <h1>Эта страница ушла за горизонт.</h1>
          <p>Проверьте адрес или вернитесь к доступным разделам T-Skills.</p>
          <div className="not-found-actions">
            <Link className="not-found-primary" href="/">
              На главную →
            </Link>
            <Link href="/tests">Открыть оценки</Link>
            <Link href="/support">Получить помощь</Link>
          </div>
        </div>
      </main>
    </div>
  );
}
