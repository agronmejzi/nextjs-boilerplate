"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { LOCALES, type MessageKey, type Permission } from "@edu/shared";
import { useSession } from "@/lib/session";
import { Loading } from "./ui";
import { BrandMark, Icon, type IconName } from "./icons";
import { GlobalSearch } from "./global-search";

type Group = "overview" | "mySpace" | "students" | "teaching" | "hr" | "finance" | "operations" | "communication" | "admin" | "platform";
const GROUPS: Group[] = ["overview", "mySpace", "students", "teaching", "hr", "finance", "operations", "communication", "admin", "platform"];

interface NavItem { href: string; label: MessageKey; perm: Permission; module?: string; group: Group; icon: IconName }

/**
 * Every destination and the permission (and subscription module) that shows it.
 * Order inside a group is the order on screen. An href may appear more than once
 * with different permissions; the first one the user may see wins.
 */
const NAV: NavItem[] = [
  { href: "/app/dashboard", label: "nav.dashboard", perm: "dashboard.read", group: "overview", icon: "grid" },
  { href: "/app/morning-report", label: "nav.morningReport", perm: "dashboard.read", group: "overview", icon: "sunrise" },
  { href: "/app/analytics", label: "nav.analytics", perm: "dashboard.read", module: "analytics", group: "overview", icon: "chart" },
  { href: "/app/morning-report", label: "nav.morningReport", perm: "finance.read", group: "overview", icon: "sunrise" },
  { href: "/app/assistant", label: "nav.assistant", perm: "assistant.use", module: "ai_assistant", group: "overview", icon: "spark" },
  { href: "/app/assistant", label: "nav.assistant", perm: "leave.request", module: "ai_assistant", group: "overview", icon: "spark" },

  { href: "/app/teacher", label: "nav.teacher", perm: "sessions.operate_own", group: "mySpace", icon: "clock" },
  { href: "/app/teacher-info", label: "nav.teacherInfo", perm: "sessions.operate_own", group: "mySpace", icon: "info" },
  { href: "/app/my-pay", label: "nav.myPay", perm: "compensation.read_own", group: "mySpace", icon: "receipt" },
  { href: "/app/student", label: "nav.myLearning", perm: "learning.submit", group: "mySpace", icon: "book" },
  { href: "/app/guardian", label: "nav.guardian", perm: "timeline.read_linked", group: "mySpace", icon: "child" },
  { href: "/app/my-transport", label: "nav.myTransport", perm: "timeline.read_linked", module: "transport", group: "mySpace", icon: "bus" },
  { href: "/app/my-wallet", label: "nav.myWallet", perm: "timeline.read_linked", group: "mySpace", icon: "wallet" },
  { href: "/app/my-career", label: "nav.myCareer", perm: "careers.apply", module: "careers", group: "mySpace", icon: "briefcase" },
  { href: "/app/career-consents", label: "nav.careerConsents", perm: "timeline.read_linked", module: "careers", group: "mySpace", icon: "check" },
  { href: "/app/employer", label: "nav.employer", perm: "careers.employer", module: "careers", group: "mySpace", icon: "briefcase" },

  { href: "/app/students", label: "nav.students", perm: "students.read", group: "students", icon: "cap" },
  { href: "/app/admissions", label: "nav.admissions", perm: "admissions.manage", group: "students", icon: "funnel" },
  { href: "/app/group-formation", label: "nav.groupFormation", perm: "admissions.manage", group: "students", icon: "users" },
  { href: "/app/student-support", label: "nav.studentSupport", perm: "support.manage", group: "students", icon: "lifebuoy" },
  { href: "/app/certificates", label: "nav.certificates", perm: "certificates.manage", group: "students", icon: "award" },
  { href: "/app/careers", label: "nav.careers", perm: "careers.manage", module: "careers", group: "students", icon: "briefcase" },

  { href: "/app/schedule", label: "nav.schedule", perm: "schedule.write", group: "teaching", icon: "calendar" },
  { href: "/app/schedule-generator", label: "nav.generator", perm: "schedule.write", group: "teaching", icon: "wand" },
  { href: "/app/verification", label: "nav.verification", perm: "schedule.write", group: "teaching", icon: "rules" },
  { href: "/app/learning", label: "nav.learning", perm: "learning.teach", group: "teaching", icon: "book" },
  { href: "/app/learning", label: "nav.learning", perm: "learning.read_all", group: "teaching", icon: "book" },
  { href: "/app/campus", label: "nav.campus", perm: "campus.attendance", group: "teaching", icon: "pin" },

  { href: "/app/hr", label: "nav.hr", perm: "hr.read", group: "hr", icon: "id" },
  { href: "/app/hr", label: "nav.hr", perm: "payroll.manage", group: "hr", icon: "id" },
  { href: "/app/staff", label: "nav.staff", perm: "hr.read", group: "hr", icon: "users" },
  { href: "/app/my-work", label: "nav.myWork", perm: "leave.request", group: "hr", icon: "user" },
  { href: "/app/leave", label: "nav.leave", perm: "leave.request", group: "hr", icon: "plane" },
  { href: "/app/substitutions", label: "nav.substitutions", perm: "substitution.manage", group: "hr", icon: "swap" },
  { href: "/app/approvals", label: "nav.approvals", perm: "teaching.approve", group: "hr", icon: "check" },
  { href: "/app/exceptions", label: "nav.exceptions", perm: "teaching.approve", group: "hr", icon: "alert" },

  { href: "/app/finance", label: "nav.finance", perm: "finance.read", group: "finance", icon: "euro" },
  { href: "/app/payroll", label: "nav.payroll", perm: "compensation.read_all", module: "payroll", group: "finance", icon: "coins" },
  { href: "/app/profitability", label: "nav.profitability", perm: "finance.read", group: "finance", icon: "pie" },
  { href: "/app/wallet", label: "nav.wallet", perm: "wallet.manage", group: "finance", icon: "wallet" },

  { href: "/app/assets", label: "nav.assets", perm: "assets.manage", group: "operations", icon: "box" },
  { href: "/app/tasks", label: "nav.tasks", perm: "tasks.use", group: "operations", icon: "tasks" },
  { href: "/app/quality", label: "nav.quality", perm: "quality.manage", group: "operations", icon: "star" },
  { href: "/app/feedback", label: "nav.feedback", perm: "quality.participate", group: "operations", icon: "chat" },
  { href: "/app/transport", label: "nav.transport", perm: "transport.manage", module: "transport", group: "operations", icon: "bus" },

  { href: "/app/notifications", label: "nav.notifyCenter", perm: "notifications.read_all", group: "communication", icon: "bell" },
  { href: "/app/announcements", label: "nav.announcements", perm: "announcements.write", group: "communication", icon: "megaphone" },

  { href: "/app/site", label: "nav.site", perm: "site.manage", module: "site_builder", group: "admin", icon: "globe" },
  { href: "/app/setup", label: "nav.setup", perm: "organization.configure", group: "admin", icon: "building" },
  { href: "/app/institution", label: "nav.institution", perm: "organization.configure", group: "admin", icon: "building" },
  { href: "/app/support", label: "nav.support", perm: "support.approve", group: "admin", icon: "key" },
  { href: "/app/subscription", label: "nav.subscription", perm: "subscription.manage", group: "admin", icon: "receipt" },
];

/** Routes only for guardians: students share the linked-timeline permission but have no children of their own. */
const GUARDIAN_ONLY = new Set(["/app/guardian", "/app/my-transport", "/app/my-wallet", "/app/career-consents"]);

const PREF_COMPACT = "edu.ui.sidebarCompact";
const PREF_CLOSED = "edu.ui.closedNavGroups";

export function LocaleSwitch({ dark = false }: { dark?: boolean }) {
  const { locale, setLocale, t } = useSession();
  return (
    <div role="group" aria-label={t("nav.language")} className={`flex rounded-lg p-0.5 text-xs ${dark ? "bg-white/10" : "bg-slate-100"}`}>
      {LOCALES.map((l) => (
        <button key={l} type="button" aria-pressed={locale === l} onClick={() => setLocale(l)}
          className={`min-h-8 min-w-9 rounded-md px-2 font-semibold uppercase transition-colors ${locale === l
            ? (dark ? "bg-white text-navy" : "bg-white text-slate-900 shadow-sm")
            : (dark ? "text-white/80 hover:text-white" : "text-slate-600 hover:text-slate-900")}`}>
          {l}
        </button>
      ))}
    </div>
  );
}

function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("");
}

function readPref<T>(key: string, fallback: T): T {
  try { const v = localStorage.getItem(key); return v ? (JSON.parse(v) as T) : fallback; } catch { return fallback; }
}

export function AppShell({ children }: { children: ReactNode }) {
  const { me, loading, t, can, hasModule, roles, orgId, setOrg, logout } = useSession();
  const path = usePathname();
  const [compact, setCompact] = useState(false);
  const [closed, setClosed] = useState<Group[]>([]);
  const [drawer, setDrawer] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLDivElement>(null);

  // UI preferences live in their own keys, apart from any academic data.
  useEffect(() => { setCompact(readPref(PREF_COMPACT, false)); setClosed(readPref<Group[]>(PREF_CLOSED, [])); }, []);
  const toggleCompact = () => setCompact((c) => { localStorage.setItem(PREF_COMPACT, JSON.stringify(!c)); return !c; });
  const toggleGroup = (g: Group) => setClosed((cur) => {
    const next = cur.includes(g) ? cur.filter((x) => x !== g) : [...cur, g];
    localStorage.setItem(PREF_CLOSED, JSON.stringify(next));
    return next;
  });

  const closeDrawer = useCallback(() => { setDrawer(false); menuButton.current?.focus(); }, []);
  useEffect(() => { setDrawer(false); }, [path]);
  useEffect(() => {
    if (!drawer) return;
    drawerRef.current?.querySelector<HTMLElement>("a,button")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); closeDrawer(); }
      if (e.key === "Tab" && drawerRef.current) {
        const f = [...drawerRef.current.querySelectorAll<HTMLElement>("a,button,select")].filter((x) => x.offsetParent !== null);
        if (!f.length) return;
        const first = f[0]!, last = f[f.length - 1]!;
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.removeEventListener("keydown", onKey); document.body.style.overflow = prev; };
  }, [drawer, closeDrawer]);

  if (loading) return <div className="p-6"><Loading /></div>;
  if (!me) {
    if (typeof window !== "undefined") window.location.href = "/login";
    return null;
  }

  type Shown = { href: string; label: MessageKey; group: Group; icon: IconName };
  const items: Shown[] = [
    ...NAV.filter((n, i) => can(n.perm) && (!n.module || hasModule(n.module)) && NAV.findIndex((x) => x.href === n.href && can(x.perm)) === i)
      .filter((n) => !GUARDIAN_ONLY.has(n.href) || roles.includes("guardian")),
    ...(me.memberships.length ? [{ href: "/app/inbox", label: "nav.inbox" as MessageKey, group: "communication" as Group, icon: "inbox" as IconName }] : []),
    { href: "/app/security", label: "nav.security" as MessageKey, group: "admin" as Group, icon: "shield" as IconName },
    ...(me.isPlatformAdmin ? [
      { href: "/app/platform", label: "nav.platform" as MessageKey, group: "platform" as Group, icon: "console" as IconName },
      { href: "/app/platform/billing", label: "nav.platformBilling" as MessageKey, group: "platform" as Group, icon: "receipt" as IconName },
      { href: "/app/platform/demo-requests", label: "nav.demoRequests" as MessageKey, group: "platform" as Group, icon: "inbox" as IconName },
    ] : []),
  ];
  // The most specific matching item is the current page ("/app/platform/billing" over "/app/platform").
  const isActive = (href: string) => path === href || (path.startsWith(`${href}/`) && !items.some((x) => x.href !== href && x.href.startsWith(`${href}/`) && (path === x.href || path.startsWith(`${x.href}/`))));
  const groups = GROUPS.map((g) => ({ g, items: items.filter((x) => x.group === g) })).filter((x) => x.items.length);
  const membership = me.memberships.find((m) => m.orgId === orgId);
  const orgName = membership?.orgName ?? me.memberships[0]?.orgName ?? t("app.name");
  const roleText = roles.map((r) => t(`role.${r}` as MessageKey)).join(", ");

  const sidebar = (mobile: boolean) => {
    const slim = compact && !mobile;
    return (
      <div className="flex h-full flex-col">
        <div className={`flex items-center gap-3 px-4 pt-5 pb-4 ${slim ? "justify-center px-2" : ""}`}>
          <Link href="/app" className="flex min-w-0 items-center gap-3 rounded-lg text-white" aria-label={orgName}>
            <BrandMark size={slim ? 30 : 34} />
            {!slim && (
              <span className="min-w-0">
                <span className="line-clamp-2 block text-[15px] font-bold leading-tight tracking-tight">{orgName}</span>
                <span className="mt-0.5 block truncate text-[9.5px] font-medium uppercase tracking-[0.14em] text-sidebar-label">{t("app.name")}</span>
              </span>
            )}
          </Link>
          {mobile && (
            <button type="button" onClick={closeDrawer} aria-label={t("nav.closeMenu")}
              className="ml-auto grid size-10 place-items-center rounded-lg text-sidebar-text hover:bg-white/10 hover:text-white">
              <Icon name="close" />
            </button>
          )}
        </div>
        <nav aria-label={t("nav.main")} className="flex-1 overflow-y-auto overscroll-contain px-3 pb-4 [scrollbar-color:#2b3d60_transparent] [scrollbar-width:thin]">
          {groups.map(({ g, items: gi }) => {
            const hasActive = gi.some((x) => isActive(x.href));
            const open = slim || hasActive || !closed.includes(g);
            return (
              <div key={g} className="mt-3 first:mt-0">
                {slim ? <div className="mx-3 my-2 border-t border-white/10" aria-hidden="true" /> : (
                  <button type="button" onClick={() => toggleGroup(g)} aria-expanded={open} disabled={hasActive}
                    title={t("nav.toggleGroup")}
                    className="flex w-full items-center justify-between rounded-md px-3 py-1.5 text-[10.5px] font-semibold uppercase tracking-[0.14em] text-sidebar-label hover:text-white disabled:cursor-default disabled:hover:text-sidebar-label">
                    {t(`nav.group.${g}` as MessageKey)}
                    {!hasActive && <Icon name="chevronDown" size={14} className={`transition-transform ${open ? "" : "-rotate-90"}`} />}
                  </button>
                )}
                {open && (
                  <ul className="mt-1 flex flex-col gap-0.5">
                    {gi.map((n) => {
                      const active = isActive(n.href);
                      return (
                        <li key={n.href}>
                          <Link href={n.href} aria-current={active ? "page" : undefined} title={slim ? t(n.label) : undefined}
                            aria-label={slim ? t(n.label) : undefined}
                            className={`flex min-h-10 items-center gap-3 rounded-[9px] px-3 py-2 text-[13.5px] transition-colors ${slim ? "justify-center px-0" : ""} ${active
                              ? "bg-brand font-semibold text-white shadow-[0_2px_8px_rgb(41_95_241/0.35)]"
                              : "text-sidebar-text hover:bg-white/[0.07] hover:text-white"}`}>
                            <Icon name={n.icon} />
                            {!slim && <span className="min-w-0 flex-1 leading-snug">{t(n.label)}</span>}
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            );
          })}
        </nav>
        {mobile ? (
          <div className="flex flex-col gap-3 border-t border-white/10 p-4">
            <div className="text-sm text-white">{me.fullName}<span className="block text-xs text-sidebar-label">{roleText}</span></div>
            <LocaleSwitch dark />
          </div>
        ) : (
          <div className="border-t border-white/10 p-3">
            <button type="button" onClick={toggleCompact} aria-pressed={compact} aria-label={compact ? t("nav.expand") : t("nav.compact")}
              title={compact ? t("nav.expand") : t("nav.compact")}
              className={`flex min-h-10 w-full items-center gap-3 rounded-[9px] px-3 text-[13px] text-sidebar-text hover:bg-white/[0.07] hover:text-white ${slim ? "justify-center px-0" : ""}`}>
              <Icon name={compact ? "expand" : "collapse"} />
              {!slim && t("nav.compact")}
            </button>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="min-h-screen bg-canvas" style={{ ["--sidebar-w" as string]: compact ? "76px" : "222px" }}>
      <aside className={`fixed inset-y-0 left-0 z-30 hidden bg-navy lg:block ${compact ? "w-[76px]" : "w-[222px]"}`}>
        {sidebar(false)}
      </aside>
      {drawer && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div className="absolute inset-0 bg-[#102348]/50" onClick={closeDrawer} aria-hidden="true" />
          <div ref={drawerRef} role="dialog" aria-modal="true" aria-label={t("nav.main")}
            className="absolute inset-y-0 left-0 w-[min(290px,86vw)] bg-navy shadow-2xl">
            {sidebar(true)}
          </div>
        </div>
      )}
      <div className={compact ? "lg:pl-[76px]" : "lg:pl-[222px]"}>
        <header className="sticky top-0 z-20 border-b border-line bg-white/95 backdrop-blur supports-[backdrop-filter]:bg-white/85">
          <div className="flex h-16 items-center gap-2 px-3 sm:gap-3 sm:px-6">
            <button ref={menuButton} type="button" onClick={() => setDrawer(true)} aria-label={t("nav.openMenu")} aria-expanded={drawer}
              className="grid size-10 place-items-center rounded-lg text-slate-700 hover:bg-slate-100 lg:hidden">
              <Icon name="menu" size={22} />
            </button>
            <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-3">
              {me.memberships.length > 1 ? (
                <select aria-label={t("nav.organization")} value={orgId ?? ""} onChange={(e) => { setOrg(e.target.value); window.location.href = "/app"; }}
                  className="min-h-10 max-w-[60vw] truncate rounded-lg border border-line bg-white px-3 text-sm font-semibold text-slate-900">
                  {me.memberships.map((m) => <option key={m.orgId} value={m.orgId}>{m.orgName}</option>)}
                </select>
              ) : (
                // The sidebar shows the school on wide screens; narrow screens keep it here.
                <strong className="min-w-0 flex-1 truncate text-[15px] text-slate-900 lg:hidden">{orgName}</strong>
              )}
              <GlobalSearch pages={items.map((x) => ({ href: x.href, label: t(x.label), group: t(`nav.group.${x.group}` as MessageKey), icon: x.icon }))} />
            </div>
            <div className="hidden sm:block"><LocaleSwitch /></div>
            {me.memberships.length > 0 && (
              <Link href="/app/inbox" aria-label={t("nav.inbox")} title={t("nav.inbox")}
                className="grid size-10 place-items-center rounded-lg text-slate-700 hover:bg-slate-100">
                <Icon name="bell" />
              </Link>
            )}
            <div className="flex items-center gap-2.5 pl-1" title={`${me.fullName} · ${roleText}`}>
              <span aria-hidden="true" className="grid size-9 place-items-center rounded-full bg-blue-100 text-[13px] font-bold text-blue-800">{initials(me.fullName)}</span>
              <span className="hidden min-w-0 leading-tight md:block">
                <span className="block max-w-[180px] truncate text-[13px] font-semibold text-slate-900">{me.fullName}</span>
                <span className="block max-w-[180px] truncate text-xs text-slate-600">{roleText}</span>
              </span>
            </div>
            <button type="button" onClick={() => void logout()} title={t("nav.logout")} aria-label={t("nav.logout")}
              className="flex min-h-10 items-center gap-2 rounded-lg px-2.5 text-sm font-medium text-slate-700 hover:bg-slate-100 hover:text-slate-900">
              <Icon name="logout" size={18} />
              <span className="hidden sm:inline">{t("nav.logout")}</span>
            </button>
          </div>
        </header>
        <main id="main" className="mx-auto w-full max-w-[1490px] px-3 py-5 sm:px-6 sm:py-7">{children}</main>
      </div>
    </div>
  );
}
