"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { useSession } from "@/lib/session";
import { LocaleSwitch } from "@/components/shell";

/** Public SaaS pages (requirement 47): landing, pricing and demo request share this frame. */
export function MarketingFrame({ children }: { children: ReactNode }) {
  const { t } = useSession();
  return (
    <div className="min-h-screen">
      <header className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-4 p-6">
        <Link href="/" className="text-lg font-bold">{t("app.name")}</Link>
        <nav aria-label="Menu" className="flex items-center gap-5 text-sm">
          <Link href="/pricing">{t("mk.pricing")}</Link>
          <Link href="/demo">{t("mk.demo")}</Link>
          <Link href="/login" className="rounded-md bg-blue-700 px-3 py-1.5 font-medium text-white">{t("landing.cta")}</Link>
          <LocaleSwitch />
        </nav>
      </header>
      <main className="mx-auto max-w-5xl px-6 pb-16">{children}</main>
      <footer className="border-t border-slate-200 py-6 text-center text-xs text-slate-500">{t("mk.footer")}</footer>
    </div>
  );
}
