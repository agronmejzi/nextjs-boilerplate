"use client";

import Link from "next/link";
import type { MessageKey } from "@edu/shared";
import { useSession } from "@/lib/session";
import { MarketingFrame } from "@/components/marketing";

const FEATURES = ["schedule", "attendance", "finance", "payroll", "parents", "admissions", "learning", "site"] as const;

export default function Home() {
  const { t } = useSession();
  return (
    <MarketingFrame>
      <section className="py-12">
        <h1 className="max-w-2xl text-4xl font-bold tracking-tight text-slate-900">{t("app.tagline")}</h1>
        <p className="mt-4 max-w-xl text-lg text-slate-700">{t("landing.p1")}</p>
        <div className="mt-8 flex flex-wrap gap-3">
          <Link href="/demo" className="rounded-md bg-blue-700 px-5 py-3 font-medium text-white hover:bg-blue-800">{t("mk.requestDemo")}</Link>
          <Link href="/pricing" className="rounded-md border border-slate-300 px-5 py-3 font-medium">{t("mk.seePlans")}</Link>
        </div>
      </section>
      <section aria-labelledby="features" className="py-8">
        <h2 id="features" className="mb-6 text-2xl font-semibold">{t("mk.featuresTitle")}</h2>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {FEATURES.map((k) => (
            <article key={k} className="rounded-lg border border-slate-200 p-4">
              <h3 className="font-semibold">{t(`mk.f.${k}` as MessageKey)}</h3>
              <p className="mt-1 text-sm text-slate-700">{t(`mk.f.${k}.d` as MessageKey)}</p>
            </article>
          ))}
        </div>
      </section>
      <p className="mt-8 text-xs text-slate-500">Pilot: Scantech Academy, Kosovë. {t("mk.synthetic")}</p>
    </MarketingFrame>
  );
}
