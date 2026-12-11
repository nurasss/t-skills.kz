import type { Metadata } from "next";

import { OrbitaApp } from "../orbita-app";

export const metadata: Metadata = {
  title: "Методология · T-Skills",
  description: "Как устроены модель качеств, алгоритмы подсчёта, адаптивная часть и методологические рамки T-Skills.",
  alternates: { canonical: "/methodology" },
};

export default function MethodologyPage() {
  return <OrbitaApp initialView="methodology" />;
}
