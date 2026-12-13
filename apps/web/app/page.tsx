"use client";

import Link from "next/link";
import { useSession } from "@/lib/session";
import { LocaleSwitch } from "@/components/shell";

export default function Home() {
  const { t } = useSession();
  return (
    <div className="min-h-screen">
      <header className="mx-auto flex max-w-5xl items-center justify-between p-6">
        <span className="text-lg font-bold">{t("app.name")}</span>
        <LocaleSwitch />
      </header>
      <main className="mx-auto max-w-5xl px-6 py-16">
        <h1 className="max-w-2xl text-4xl font-bold tracking-tight text-slate-900">{t("app.tagline")}</h1>
        <p className="mt-4 max-w-xl text-lg text-slate-700">{t("landing.p1")}</p>
        <Link href="/login" className="mt-8 inline-block rounded-md bg-blue-700 px-5 py-3 font-medium text-white hover:bg-blue-800 focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2">
          {t("landing.cta")}
        </Link>
        <p className="mt-16 text-xs text-slate-500">Pilot: Scantech Academy, Kosovë. Faza 1, të dhëna sintetike.</p>
      </main>
    </div>
  );
}
