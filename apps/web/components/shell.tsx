"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { LOCALES, type MessageKey, type Permission } from "@edu/shared";
import { useSession } from "@/lib/session";
import { Loading } from "./ui";

const NAV: { href: string; label: MessageKey; perm: Permission; module?: string }[] = [
  { href: "/app/dashboard", label: "nav.dashboard", perm: "dashboard.read" },
  { href: "/app/morning-report", label: "nav.morningReport", perm: "dashboard.read" },
  { href: "/app/analytics", label: "nav.analytics", perm: "dashboard.read", module: "analytics" },
  { href: "/app/morning-report", label: "nav.morningReport", perm: "finance.read" },
  { href: "/app/assistant", label: "nav.assistant", perm: "assistant.use", module: "ai_assistant" },
  { href: "/app/assistant", label: "nav.assistant", perm: "leave.request", module: "ai_assistant" },
  { href: "/app/students", label: "nav.students", perm: "students.read" },
  { href: "/app/schedule", label: "nav.schedule", perm: "schedule.write" },
  { href: "/app/schedule-generator", label: "nav.generator", perm: "schedule.write" },
  { href: "/app/verification", label: "nav.verification", perm: "schedule.write" },
  { href: "/app/teacher", label: "nav.teacher", perm: "sessions.operate_own" },
  { href: "/app/teacher-info", label: "nav.teacherInfo", perm: "sessions.operate_own" },
  { href: "/app/my-pay", label: "nav.myPay", perm: "compensation.read_own" },
  { href: "/app/student", label: "nav.myLearning", perm: "learning.submit" },
  { href: "/app/guardian", label: "nav.guardian", perm: "timeline.read_linked" },
  { href: "/app/learning", label: "nav.learning", perm: "learning.teach" },
  { href: "/app/learning", label: "nav.learning", perm: "learning.read_all" },
  { href: "/app/approvals", label: "nav.approvals", perm: "teaching.approve" },
  { href: "/app/exceptions", label: "nav.exceptions", perm: "teaching.approve" },
  { href: "/app/payroll", label: "nav.payroll", perm: "compensation.read_all", module: "payroll" },
  { href: "/app/my-work", label: "nav.myWork", perm: "leave.request" },
  { href: "/app/leave", label: "nav.leave", perm: "leave.request" },
  { href: "/app/hr", label: "nav.hr", perm: "hr.read" },
  { href: "/app/hr", label: "nav.hr", perm: "payroll.manage" },
  { href: "/app/staff", label: "nav.staff", perm: "hr.read" },
  { href: "/app/substitutions", label: "nav.substitutions", perm: "substitution.manage" },
  { href: "/app/finance", label: "nav.finance", perm: "finance.read" },
  { href: "/app/profitability", label: "nav.profitability", perm: "finance.read" },
  { href: "/app/admissions", label: "nav.admissions", perm: "admissions.manage" },
  { href: "/app/group-formation", label: "nav.groupFormation", perm: "admissions.manage" },
  { href: "/app/student-support", label: "nav.studentSupport", perm: "support.manage" },
  { href: "/app/certificates", label: "nav.certificates", perm: "certificates.manage" },
  { href: "/app/assets", label: "nav.assets", perm: "assets.manage" },
  { href: "/app/tasks", label: "nav.tasks", perm: "tasks.use" },
  { href: "/app/quality", label: "nav.quality", perm: "quality.manage" },
  { href: "/app/feedback", label: "nav.feedback", perm: "quality.participate" },
  { href: "/app/support", label: "nav.support", perm: "support.approve" },
  { href: "/app/subscription", label: "nav.subscription", perm: "subscription.manage" },
  { href: "/app/institution", label: "nav.institution", perm: "organization.configure" },
  { href: "/app/campus", label: "nav.campus", perm: "campus.attendance" },
  { href: "/app/transport", label: "nav.transport", perm: "transport.manage", module: "transport" },
  { href: "/app/my-transport", label: "nav.myTransport", perm: "timeline.read_linked", module: "transport" },
  { href: "/app/wallet", label: "nav.wallet", perm: "wallet.manage" },
  { href: "/app/my-wallet", label: "nav.myWallet", perm: "timeline.read_linked" },
  { href: "/app/careers", label: "nav.careers", perm: "careers.manage", module: "careers" },
  { href: "/app/site", label: "nav.site", perm: "site.manage", module: "site_builder" },
  { href: "/app/employer", label: "nav.employer", perm: "careers.employer", module: "careers" },
  { href: "/app/my-career", label: "nav.myCareer", perm: "careers.apply", module: "careers" },
  { href: "/app/career-consents", label: "nav.careerConsents", perm: "timeline.read_linked", module: "careers" },
  { href: "/app/notifications", label: "nav.notifyCenter", perm: "notifications.read_all" },
  { href: "/app/announcements", label: "nav.announcements", perm: "announcements.write" },
];

export function LocaleSwitch() {
  const { locale, setLocale } = useSession();
  return (
    <div role="group" aria-label="Language" className="flex gap-1 text-xs">
      {LOCALES.map((l) => (
        <button key={l} type="button" aria-pressed={locale === l} onClick={() => setLocale(l)}
          className={`rounded px-2 py-1 font-semibold uppercase ${locale === l ? "bg-slate-900 text-white" : "text-slate-700 hover:bg-slate-200"}`}>
          {l}
        </button>
      ))}
    </div>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const { me, loading, t, can, hasModule, roles, orgId, setOrg, logout } = useSession();
  const path = usePathname();
  if (loading) return <div className="p-6"><Loading /></div>;
  if (!me) {
    if (typeof window !== "undefined") window.location.href = "/login";
    return null;
  }
  const items = [
    ...NAV.filter((n, i) => can(n.perm) && (!n.module || hasModule(n.module)) && NAV.findIndex((x) => x.href === n.href && can(x.perm)) === i)
      // Students share the linked-timeline permission but have no children of their own.
      .filter((n) => (n.href !== "/app/guardian" && n.href !== "/app/my-transport" && n.href !== "/app/my-wallet" && n.href !== "/app/career-consents") || roles.includes("guardian")),
    ...(me.memberships.length ? [{ href: "/app/inbox", label: "nav.inbox" as MessageKey }] : []),
    ...(me.isPlatformAdmin ? [{ href: "/app/platform", label: "nav.platform" as MessageKey }, { href: "/app/platform/billing", label: "nav.platformBilling" as MessageKey }, { href: "/app/platform/demo-requests", label: "nav.demoRequests" as MessageKey }] : []),
    { href: "/app/security", label: "nav.security" as MessageKey },
  ];
  // The most specific matching item is the current page ("/app/platform/billing" over "/app/platform").
  const isActive = (href: string) => path === href || (path.startsWith(`${href}/`) && !items.some((x) => x.href !== href && x.href.startsWith(`${href}/`) && (path === x.href || path.startsWith(`${x.href}/`))));
  return (
    <div className="min-h-screen">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-3">
            <Link href="/app" className="font-bold text-slate-900">{t("app.name")}</Link>
            {me.memberships.length > 1 ? (
              <select aria-label={t("nav.organization")} value={orgId ?? ""} onChange={(e) => { setOrg(e.target.value); window.location.href = "/app"; }}
                className="rounded border border-slate-300 px-2 py-1 text-sm">
                {me.memberships.map((m) => <option key={m.orgId} value={m.orgId}>{m.orgName}</option>)}
              </select>
            ) : (
              <span className="text-sm text-slate-600">{me.memberships[0]?.orgName}</span>
            )}
          </div>
          <div className="flex items-center gap-3 text-sm">
            <span className="text-slate-700">{me.fullName} · {roles.map((r) => t(`role.${r}` as MessageKey)).join(", ")}</span>
            <LocaleSwitch />
            <button type="button" onClick={() => void logout()} className="text-blue-800 hover:underline">{t("nav.logout")}</button>
          </div>
        </div>
        <nav aria-label="Main" className="mx-auto flex max-w-6xl gap-1 overflow-x-auto px-4 lg:flex-wrap lg:overflow-visible">
          {items.map((n) => (
            <Link key={n.href} href={n.href} aria-current={isActive(n.href) ? "page" : undefined}
              className={`whitespace-nowrap border-b-2 px-3 py-2 text-sm ${isActive(n.href) ? "border-blue-700 font-semibold text-blue-800" : "border-transparent text-slate-700 hover:text-slate-900"}`}>
              {t(n.label)}
            </Link>
          ))}
        </nav>
      </header>
      <main className="mx-auto max-w-6xl p-4">{children}</main>
    </div>
  );
}
