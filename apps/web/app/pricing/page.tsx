"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { formatMoney, type MessageKey } from "@edu/shared";
import { API_URL } from "@/lib/api";
import { useSession } from "@/lib/session";
import { MarketingFrame } from "@/components/marketing";

interface Plan { code: string; name: string; modules: string[]; limits: Record<string, number | null>; trialDays: number; monthlyCents: number | null; annualCents: number | null; priceStatus: "published" | "on_request" }

/** Public plans. A price appears only after the platform owner approved commercial pricing (requirement 49). */
export default function PricingPage() {
  const { t, locale } = useSession();
  const [plans, setPlans] = useState<Plan[] | null>(null);
  useEffect(() => { fetch(`${API_URL}/v1/public/plans`).then((r) => r.json()).then(setPlans).catch(() => setPlans([])); }, []);
  const money = (c: number) => formatMoney(c, "EUR", locale === "en" ? "en-GB" : "de-DE");
  return (
    <MarketingFrame>
      <h1 className="py-8 text-3xl font-bold">{t("mk.pricingTitle")}</h1>
      {plans?.some((p) => p.priceStatus === "on_request") && <p role="note" className="mb-6 rounded-[10px] border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{t("mk.pricesPending")}</p>}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {plans?.map((p) => (
          <article key={p.code} className="flex flex-col gap-2 rounded-lg border border-line p-5">
            <h2 className="text-xl font-semibold">{p.name}</h2>
            <p className="text-2xl font-bold">{p.monthlyCents !== null ? `${money(p.monthlyCents)} / ${t("mk.month")}` : t("mk.onRequest")}</p>
            <ul className="text-sm text-slate-700">
              <li>{t("mk.students")}: {p.limits.students ?? t("mk.unlimited")}</li>
              <li>{t("mk.staff")}: {p.limits.staff ?? t("mk.unlimited")}</li>
              <li>{t("mk.branches")}: {p.limits.campuses ?? t("mk.unlimited")}</li>
              {p.trialDays > 0 && <li>{t("mk.trial")}: {p.trialDays} {t("mk.days")}</li>}
            </ul>
            {p.modules.length > 0 && <p className="text-xs text-slate-600">{p.modules.map((m) => t(`module.${m}` as MessageKey)).join(" · ")}</p>}
            <Link href={`/demo?plan=${p.code}`} className="mt-auto rounded-md bg-blue-700 px-4 py-2 text-center text-sm font-medium text-white">{t("mk.requestDemo")}</Link>
          </article>
        ))}
      </div>
    </MarketingFrame>
  );
}
