"use client";

import Link from "next/link";
import { useEffect } from "react";

import { BrandIcon } from "@/app/brand/brand-icon";

export default function ErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error("orbita_render_error", { hasReset: Boolean(reset) });
  }, [reset]);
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
            ВРЕМЕННО НЕДОСТУПНО
          </span>
          <h1>Не удалось открыть этот экран.</h1>
          <p>Попробуйте ещё раз. Сохранённые данные не должны измениться.</p>
          <div className="not-found-actions">
            <button className="not-found-primary" type="button" onClick={() => reset()}>
              Повторить →
            </button>
            <Link href="/">На главную</Link>
          </div>
        </div>
      </main>
    </div>
  );
}
